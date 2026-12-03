import { LuaFactory, type LuaEngine as WasmoonEngine } from "wasmoon";
import wasmUrl from "wasmoon/dist/glue.wasm?url";
import { Signal } from "./datatypes";
import { game as defaultGame } from "./gameTree";
import { DataModel, LocalScript, ModuleScript, Script } from "./instance";
import { MockRobloxApi, moduleLuaSource } from "./mockRobloxApi";
import { preprocessLuau } from "./luauPreprocessor";

export interface OutputLog {
  timestamp: number;
  type: "print" | "warn" | "error";
  scriptName: string;
  message: string;
  line?: number;
}
export interface LuaEngineOptions {
  game?: DataModel;
  wasmUri?: string;
  frameMilliseconds?: number;
  instructionTimeout?: number;
  maxLogs?: number;
  clientMode?: boolean;
}
/** One shared Lua state with isolated script environments and cooperatively scheduled coroutines. */
export class LuaEngine {
  readonly logs: OutputLog[] = [];
  readonly BeforeHeartbeat = new Signal<[number]>();
  readonly Output = new Signal<[OutputLog]>();
  private lua?: WasmoonEngine;
  private bridge?: MockRobloxApi;
  private timer?: ReturnType<typeof setTimeout>;
  private startedAt = 0;
  private lastFrame = 0;
  private stopped = false;
  private pending: { callback: number; args: unknown[] }[] = [];
  private initializing?: Promise<void>;
  constructor(private options: LuaEngineOptions = {}) {}
  initialize(): Promise<void> {
    if (this.stopped) return Promise.reject(new Error("Engine is disposed"));
    return (this.initializing ??= this.initializeState());
  }
  private async initializeState(): Promise<void> {
    const factory = new LuaFactory(this.options.wasmUri ?? wasmUrl);
    const lua = await factory.createEngine({
      enableProxy: false,
      functionTimeout: this.options.instructionTimeout ?? 100,
    });
    if (this.stopped) {
      lua.global.close();
      throw new Error("Engine is disposed");
    }
    this.lua = lua;
    this.startedAt = this.lastFrame = performance.now();
    lua.global.set(
      "__clock",
      () => (performance.now() - this.startedAt) / 1000,
    );
    lua.global.set("__tick", () => Date.now() / 1000);
    lua.global.set(
      "__log",
      (type: OutputLog["type"], scriptName: string, message: string) =>
        this.log(type, scriptName, message),
    );
    lua.doStringSync(SCHEDULER_LUA);
    this.bridge = new MockRobloxApi(this.options.game ?? defaultGame, {
      enqueue: (callback, args) => {
        if (!this.stopped) this.pending.push({ callback, args });
      },
      moduleSource: moduleLuaSource,
      clientMode: this.options.clientMode,
    });
    this.bridge.install(lua);
    this.scheduleFrame();
  }
  /** Resolves after launch, not after all spawned tasks complete. Output carries asynchronous errors. */
  async runScript(script: Script | LocalScript | ModuleScript): Promise<void> {
    await this.initialize();
    if (script instanceof ModuleScript)
      throw new Error("ModuleScripts must be executed through require");
    if (!script.Enabled) return;
    this.launch(script.Source, script.GetFullName(), script);
  }
  async execute(
    source: string,
    scriptName = "Command",
    script?: Script | LocalScript,
  ): Promise<void> {
    await this.initialize();
    this.launch(source, scriptName, script);
  }
  private launch(
    source: string,
    name: string,
    script?: Script | LocalScript,
  ): void {
    try {
      this.lua!.global.set("__source", preprocessLuau(source));
      this.lua!.global.set("__scriptName", name);
      this.lua!.doStringSync(
        `__launch(__source, __scriptName, ${this.bridge!.reference(script)})`,
      );
      this.pump();
    } catch (error) {
      this.log("error", name, String(error));
    }
  }
  private log(
    type: OutputLog["type"],
    scriptName: string,
    message: string,
  ): void {
    const match = type === "error" ? message.match(/:(\d+):/) : null;
    const entry: OutputLog = {
      timestamp: Date.now(),
      type,
      scriptName,
      message,
      ...(match ? { line: Number(match[1]) } : {}),
    };
    this.logs.push(entry);
    const max = Math.max(1, this.options.maxLogs ?? 2000);
    if (this.logs.length > max) this.logs.splice(0, this.logs.length - max);
    this.Output.Fire(entry);
  }
  /** Dispatch queued host signals without advancing world time. */
  flushEvents(): void {
    this.pump();
  }
  private pump(): void {
    if (!this.lua || !this.bridge || this.stopped) return;
    const pending = this.pending.splice(0, 1000);
    for (const event of pending)
      this.lua.doStringSync(
        `__dispatch(${event.callback}${event.args.length ? "," : ""}${event.args.map((a) => this.bridge!.reference(a)).join(",")})`,
      );
    this.lua.doStringSync("__pump()");
  }
  private scheduleFrame(): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      if (this.stopped) return;
      const now = performance.now(),
        dt = (now - this.lastFrame) / 1000;
      this.lastFrame = now;
      try {
        this.BeforeHeartbeat.Fire(Math.min(dt, 0.1));
        this.bridge!.step(dt, (now - this.startedAt) / 1000);
        this.pump();
      } catch (error) {
        this.log("error", "Scheduler", String(error));
      }
      this.scheduleFrame();
    }, this.options.frameMilliseconds ?? 16);
  }
  clearOutput(): void {
    this.logs.length = 0;
  }
  dispose(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.pending = [];
    this.bridge?.dispose();
    this.lua?.global.close();
    this.lua = undefined;
    this.Output.DisconnectAll();
    this.BeforeHeartbeat.DisconnectAll();
  }
}
export { LuaEngine as RobloxLuaEngine };

const SCHEDULER_LUA = `
local debug = debug
local tasks, contexts, current = {}, setmetatable({}, {__mode='k'}), nil
local clock = __clock
function time() return clock() end
function tick() return __tick() end
function __context() return current or 'Runtime' end
local function output(kind, ...)
  local args=table.pack(...); for i=1,args.n do args[i]=tostring(args[i]) end
  __log(kind, __context(), table.concat(args, '\\t', 1, args.n))
end
function print(...) output('print', ...) end
function warn(...) output('warn', ...) end
local function add(fn, context, delay, ...)
  local co = type(fn)=='thread' and fn or coroutine.create(fn)
  contexts[co]=context
  tasks[#tasks+1]={co=co, due=clock()+math.max(0,delay), args=table.pack(...)}
  return co
end
function __schedule(fn, context, ...) return add(fn,context,0,...) end
task={}
function task.spawn(fn, ...) assert(type(fn)=='function' or type(fn)=='thread', 'task.spawn expects function'); return add(fn,__context(),0,...) end
function task.defer(fn, ...) return task.spawn(fn,...) end
function task.delay(seconds, fn, ...) assert(type(seconds)=='number','delay expects seconds'); return add(fn,__context(),seconds,...) end
function task.wait(seconds) return coroutine.yield({wait=math.max(0,tonumber(seconds) or 0), start=clock()}) end
function task.cancel(co)
  for i=#tasks,1,-1 do if tasks[i].co==co then table.remove(tasks,i) end end
  if coroutine.status(co)~='dead' then coroutine.close(co) end
end
wait=task.wait
-- The browser runtime has no filesystem/process API. Keep the hook API private.
io=nil; os=nil; package=nil; dofile=nil; loadfile=nil; _G.debug=nil
function __pump()
  local now=clock()
  local ready={}
  for i=#tasks,1,-1 do
    if tasks[i].due<=now then table.insert(ready,1,table.remove(tasks,i)) end
  end
  for _,t in ipairs(ready) do
    current=contexts[t.co] or 'Runtime'
    -- Bound each coroutine resume, including callbacks and code resumed after wait.
    local instructions=0
    debug.sethook(t.co,function() instructions=instructions+1000; if instructions>1000000 then error('Script instruction budget exceeded') end end,'',1000)
    if t.waitStart then t.args=table.pack(clock()-t.waitStart) end
    local ok,result=coroutine.resume(t.co,table.unpack(t.args,1,t.args.n))
    debug.sethook(t.co)
    if not ok then __log('error',current,debug.traceback(t.co,tostring(result)))
    elseif coroutine.status(t.co)~='dead' then
      if type(result)=='table' and result.signal then
        local co=t.co
        result.signal:Once(function(...) add(co,contexts[co],0,...) end)
      else
        local delay=type(result)=='table' and result.wait or 0
        local start=type(result)=='table' and result.start or now
        tasks[#tasks+1]={co=t.co,due=now+delay,args=table.pack(now-start),waitStart=start}
      end
    end
    current=nil
  end
  for _,t in ipairs(tasks) do if t.waitStart then t.args=table.pack(clock()-t.waitStart) end end
end
function __launch(source, name, scriptObject)
  local env=setmetatable({script=scriptObject},{__index=_G})
  local fn,err=load(source,'@'..name,'t',env)
  if not fn then __log('error',name,err); return end
  add(fn,name,0)
end
`;
