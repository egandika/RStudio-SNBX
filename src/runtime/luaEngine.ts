import { RUNTIME_CAPABILITIES } from "./runtimeCapabilities";
import { LuaFactory, type LuaEngine as WasmoonEngine } from "wasmoon";
import wasmUrl from "wasmoon/dist/glue.wasm?url";
import { Signal } from "./datatypes";
import { game as defaultGame } from "./gameTree";
import { DataModel, LocalScript, ModuleScript, Script, StructuredDataBudget, cloneRuntimeValue } from "./instance";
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
  manualTime?: boolean;
  randomSeed?: number;
  instructionTimeout?: number;
  maxLogs?: number;
  clientMode?: boolean;
  maxMemoryBytes?: number;
  maxQueuedTasks?: number;
  maxPendingEvents?: number;
  maxLogChars?: number;
  maxSourceBytes?: number;
  maxScriptDataBytes?:number;
  maxScriptInstances?:number;
  maxTweens?:number;
  maxTagNames?:number;
  maxTagAssociations?:number;
}
/** One shared Lua state with isolated script environments and cooperatively scheduled coroutines. */
export class LuaEngine {
  readonly logs: OutputLog[] = [];
  readonly BeforeHeartbeat = new Signal<[number]>();
  readonly Output = new Signal<[OutputLog]>();
  private lua?: WasmoonEngine;
  private bridge?: MockRobloxApi;
  private timer?: ReturnType<typeof setTimeout>;
  private currentRealm: "server"|"client" = "server";
  private simulationTime = 0;
  private totalLogs = 0;
  private errorCount = 0;
  private startedAt = 0;
  private lastFrame = 0;
  private stopped = false;
  private pending: { callback: number; args: unknown[];realm?:"server"|"client";bytes:number }[] = [];
  private pendingBytes=0;
  private readonly eventBudget=new StructuredDataBudget(RUNTIME_CAPABILITIES.limits.pendingHostEventBytes);
  private initializing?: Promise<void>;
  private readonly limits: {memory:number;tasks:number;events:number;logChars:number;source:number;logs:number;data:number;instances:number;tweens:number;tagNames:number;tagAssociations:number};
  private droppedEvents = 0;
  constructor(private options: LuaEngineOptions = {}) {
    const bounded=(value:number|undefined,fallback:number,min=1):number => {
      if(value===undefined)return fallback;
      if(!Number.isSafeInteger(value)||value<min||value>fallback)throw new Error(`Resource limit must be an integer from ${min} to ${fallback}`);
      return value;
    };
    if(options.randomSeed!==undefined&&(!Number.isSafeInteger(options.randomSeed)||options.randomSeed<0||options.randomSeed>0xffffffff))throw new Error("Invalid random seed");
    const defaults=RUNTIME_CAPABILITIES.limits;
    this.limits={data:bounded(options.maxScriptDataBytes,defaults.scriptDataBytes),instances:bounded(options.maxScriptInstances,defaults.scriptInstances),tweens:bounded(options.maxTweens,defaults.tweens),tagNames:bounded(options.maxTagNames,defaults.tagNames),tagAssociations:bounded(options.maxTagAssociations,defaults.tagAssociations),memory:bounded(options.maxMemoryBytes,defaults.luaMemoryBytes,1024*1024),tasks:bounded(options.maxQueuedTasks,defaults.queuedTasks),events:bounded(options.maxPendingEvents,defaults.pendingHostEvents),logChars:bounded(options.maxLogChars,defaults.logCharacters,64),source:bounded(options.maxSourceBytes,defaults.sourceBytes),logs:bounded(options.maxLogs,defaults.retainedLogs)};
  }
  getResourceSnapshot() {
    return {isolation:RUNTIME_CAPABILITIES.execution.isolation,safeForUntrustedCode:false as const,
      totalLogs:this.totalLogs,errorCount:this.errorCount,manualTime:this.options.manualTime===true,simulationTime:this.simulationTime,allocations:this.bridge?.getAllocationSnapshot()??null,disposed:this.stopped,luaMemoryUsedBytes:this.lua?.global.getMemoryUsed()??0,luaMemoryLimitBytes:this.limits.memory,
      pendingHostEventBytes:this.pendingBytes,pendingHostEventByteLimit:RUNTIME_CAPABILITIES.limits.pendingHostEventBytes,pendingHostEvents:this.pending.length,droppedHostEvents:this.droppedEvents,queuedTaskLimit:this.limits.tasks,
      sourceLimitBytes:this.limits.source,retainedLogLimit:this.limits.logs,logCharacterLimit:this.limits.logChars};
  }
  private checkSource(source:string):void {
    if(source.length>this.limits.source||new TextEncoder().encode(source).byteLength>this.limits.source)throw new Error('Script source exceeds resource limit');
  }
  initialize(): Promise<void> {
    if (this.stopped) return Promise.reject(new Error("Engine is disposed"));
    return (this.initializing ??= this.initializeState());
  }
  private async initializeState(): Promise<void> {
    const factory = new LuaFactory(this.options.wasmUri ?? wasmUrl);
    const lua = await factory.createEngine({
      enableProxy: false,
      traceAllocations: true,
      functionTimeout: this.options.instructionTimeout ?? 100,
    });
    if (this.stopped) {
      lua.global.close();
      throw new Error("Engine is disposed");
    }
    lua.global.setMemoryMax(this.limits.memory);
    this.lua = lua;
    lua.global.set("__taskLimit", this.limits.tasks);
    lua.global.set("__pumpLimit", RUNTIME_CAPABILITIES.limits.queuedResumesPerPump);
    this.startedAt = this.lastFrame = performance.now();
    lua.global.set(
      "__clock",
      () => this.options.manualTime ? this.simulationTime : (performance.now() - this.startedAt) / 1000,
    );
    lua.global.set("__tick", () => this.options.manualTime ? this.simulationTime : Date.now() / 1000);
    lua.global.set(
      "__log",
      (type: OutputLog["type"], scriptName: string, message: string) =>
        this.log(type, scriptName, message),
    );
    this.currentRealm=this.options.clientMode?"client":"server";
    lua.global.set("__defaultRealm",this.currentRealm);
    lua.global.set("__setRealm",(realm:"server"|"client")=>{this.currentRealm=realm;});
    lua.doStringSync(SCHEDULER_LUA);
    this.bridge = new MockRobloxApi(this.options.game ?? defaultGame, {
      enqueue: (callback, args,realm) => {
        if (!this.stopped) {
          if(this.pending.length>=this.limits.events){this.droppedEvents++;return;}
          try{
            const bytes=this.eventBudget.measure(args);
            if(this.pendingBytes+bytes>RUNTIME_CAPABILITIES.limits.pendingHostEventBytes){this.droppedEvents++;return;}
            // Queue owns structured payloads; later sender mutation cannot grow them.
            const snapshot=cloneRuntimeValue(args,new Map()) as unknown[];
            this.pending.push({ callback, args:snapshot,bytes,realm });this.pendingBytes+=bytes;
          }catch{this.droppedEvents++;}
        }
      },
      moduleSource: module => {this.checkSource(module.Source);return moduleLuaSource(module);},
      clientMode: this.options.clientMode,
      realm:()=>this.currentRealm,
      maxScriptDataBytes:this.limits.data,
      allocationLimits:{instances:this.limits.instances,tweens:this.limits.tweens,tagNames:this.limits.tagNames,tagAssociations:this.limits.tagAssociations},
    });
    this.bridge.install(lua);
    if(this.options.randomSeed!==undefined)lua.doStringSync(`math.randomseed(${this.options.randomSeed})`);
    if(!this.options.manualTime)this.scheduleFrame();
  }
  /** Resolves after launch, not after all spawned tasks complete. Output carries asynchronous errors. */
  async runScript(script: Script | LocalScript | ModuleScript): Promise<void> {
    this.checkSource(script.Source);
    await this.initialize();
    if (script instanceof ModuleScript)
      throw new Error("ModuleScripts must be executed through require");
    if (!script.Enabled) return;
    this.launch(script.Source, script.GetFullName(), script,script instanceof LocalScript?"client":"server");
  }
  async execute(
    source: string,
    scriptName = "Command",
    script?: Script | LocalScript,
  ): Promise<void> {
    this.checkSource(source);
    await this.initialize();
    this.launch(source, scriptName, script);
  }
  private launch(
    source: string,
    name: string,
    script?: Script | LocalScript,
    realm: "server"|"client"=this.options.clientMode?"client":"server",
  ): void {
    try {
      this.lua!.global.set("__source", preprocessLuau(source));
      this.lua!.global.set("__scriptName", name);
      this.lua!.doStringSync(
        `__launch(__source, __scriptName, ${this.bridge!.reference(script)}, "${realm}")`,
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
    message = message.length>this.limits.logChars ? message.slice(0,this.limits.logChars-12)+"…[truncated]" : message;
    scriptName = scriptName.slice(0,256);
    const match = type === "error" ? message.match(/:(\d+):/) : null;
    const entry: OutputLog = {
      timestamp: this.options.manualTime ? this.simulationTime*1000 : Date.now(),
      type,
      scriptName,
      message,
      ...(match ? { line: Number(match[1]) } : {}),
    };
    this.totalLogs++;if(type==="error")this.errorCount++;
    this.logs.push(entry);
    const max = this.limits.logs;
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
    let rejected=0, firstFailure="";
    for (const event of pending) {
      this.pendingBytes-=event.bytes;
      const previousRealm=this.currentRealm;this.currentRealm=event.realm??previousRealm;
      try {
        this.lua.doStringSync(
          `__dispatch(${event.callback}${event.args.length ? "," : ""}${event.args.map((a) => this.bridge!.reference(a)).join(",")})`,
        );
      } catch(error) { rejected++;if(!firstFailure)firstFailure=String(error); }finally{this.currentRealm=previousRealm;}
    }
    if(rejected) {
      this.droppedEvents+=rejected;
      this.log("error","Scheduler",`${rejected} host events could not be dispatched: ${firstFailure}`);
    }
    this.lua.doStringSync("__pump()");
  }
  /** Explicit simulation step; available only in a manually clocked disposable engine. */
  step(dt:number):void {
    if(!this.options.manualTime||!this.lua||!this.bridge||this.stopped)throw new Error('Manual engine is not ready');
    if(!Number.isFinite(dt)||dt<=0||dt>0.1)throw new Error('Manual step must be >0 and <=0.1 seconds');
    this.simulationTime+=dt;
    try{this.BeforeHeartbeat.Fire(dt);this.bridge.step(dt,this.simulationTime);this.pump();}
    catch(error){this.log('error','Scheduler',String(error));}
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
  reportRuntimeError(source:string,message:string):void {this.log("error",source,message);}
  clearOutput(): void {
    this.logs.length = 0;
  }
  dispose(): void {
    this.stopped = true;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.pending = [];this.pendingBytes=0;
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
local realms=setmetatable({}, {__mode='k'})
local currentRealm, defaultRealm, setRealm=__defaultRealm,__defaultRealm,__setRealm
function __executionRealm() return currentRealm end
local cancelled = setmetatable({}, {__mode='k'})
local waitConnections = setmetatable({}, {__mode='k'})
local clock = __clock
local taskLimit, pumpLimit = __taskLimit, __pumpLimit
local deferred={}
local queuedCount=0
local function enqueue(t,queue)
  assert(queuedCount<taskLimit, "Scheduled task resource limit exceeded")
  queuedCount=queuedCount+1;t.queued=true;queue[#queue+1]=t
end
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
  if cancelled[co] or coroutine.status(co)=='dead' then return co end
  contexts[co]=context;realms[co]=realms[co] or currentRealm
  enqueue({co=co, due=clock()+math.max(0,delay), args=table.pack(...)},tasks)
  return co
end
function __schedule(fn, context, realm, ...) local co=coroutine.create(fn);realms[co]=realm;return add(co,context,0,...) end
local resumeTask
task={}
function task.spawn(fn, ...) assert(type(fn)=='function' or type(fn)=='thread', 'task.spawn expects function'); local context=__context(); local co=type(fn)=='thread' and fn or coroutine.create(fn); contexts[co]=context; realms[co]=realms[co] or currentRealm; resumeTask({co=co,args=table.pack(...)}); return co end
function task.defer(fn, ...)
  assert(type(fn)=='function' or type(fn)=='thread', 'task.defer expects function')
  local co=type(fn)=='thread' and fn or coroutine.create(fn)
  contexts[co]=__context();realms[co]=realms[co] or currentRealm
  enqueue({co=co,args=table.pack(...)},deferred)
  return co
end
function task.delay(seconds, fn, ...) assert(type(seconds)=='number','delay expects seconds'); return add(fn,__context(),seconds,...) end
function task.wait(seconds) return coroutine.yield({wait=math.max(0,tonumber(seconds) or 0), start=clock()}) end
function task.cancel(co)
  assert(type(co)=='thread', 'task.cancel expects a coroutine')
  assert(co~=coroutine.running(), 'Cannot cancel the currently running thread')
  cancelled[co]=true
  if waitConnections[co] then waitConnections[co]:Disconnect(); waitConnections[co]=nil end
  for _,queue in ipairs({tasks,deferred}) do for i=#queue,1,-1 do if queue[i].co==co then table.remove(queue,i);queuedCount=queuedCount-1 end end end
  if coroutine.status(co)~='dead' then coroutine.close(co) end
end
wait=task.wait
-- The browser runtime has no filesystem/process API. Keep the hook API private.
io=nil; os=nil; package=nil; dofile=nil; loadfile=nil; _G.debug=nil
resumeTask=function(t)
    if t.queued then queuedCount=queuedCount-1;t.queued=false end
    if not cancelled[t.co] and coroutine.status(t.co)~='dead' then
    local previous,previousRealm=current,currentRealm
    currentRealm=realms[t.co] or defaultRealm;setRealm(currentRealm)
    current=contexts[t.co] or 'Runtime'
    -- Bound each coroutine resume, including callbacks and code resumed after wait.
    local instructions=0
    debug.sethook(t.co,function() instructions=instructions+1000; if instructions>1000000 then error('Script instruction budget exceeded') end end,'',1000)
    if t.waitStart then t.args=table.pack(clock()-t.waitStart) end
    local ok,result=coroutine.resume(t.co,table.unpack(t.args,1,t.args.n))
    debug.sethook(t.co)
    if not ok then __log('error',current,debug.traceback(t.co,tostring(result)))
    elseif coroutine.status(t.co)~='dead' then
      local scheduled,problem=pcall(function()
      if type(result)=='table' and result.signal then
        local co=t.co
        waitConnections[co]=result.signal:Once(function(...) waitConnections[co]=nil; add(co,contexts[co],0,...) end)
      else
        local delay=type(result)=='table' and result.wait or 0
        local start=type(result)=='table' and result.start or clock()
        enqueue({co=t.co,due=clock()+delay,args=table.pack(clock()-start),waitStart=start},tasks)
      end
      end)
      if not scheduled then __log('error',current,tostring(problem));coroutine.close(t.co) end
    end
    current=previous;currentRealm=previousRealm;setRealm(currentRealm)
    end
end
function __pump()
  local now=clock()
  local ready={}
  for i=#tasks,1,-1 do
    if tasks[i].due<=now then table.insert(ready,1,table.remove(tasks,i)) end
  end
  local budget=pumpLimit
  local function run(t) budget=budget-1;resumeTask(t) end
  local function flushDeferred()
    -- One shared budget for the whole pump, not a fresh budget per task.
    while #deferred>0 and budget>0 do
      run(table.remove(deferred,1))
    end
  end
  flushDeferred()
  for _,t in ipairs(ready) do
    if budget>0 then run(t);flushDeferred() else tasks[#tasks+1]=t end
  end
  for _,t in ipairs(tasks) do if t.waitStart then t.args=table.pack(clock()-t.waitStart) end end
end
function __userEnvironment(scriptObject)
  local env={script=scriptObject}
  local names={'assert','error','ipairs','next','pairs','pcall','select','tonumber','tostring','type','xpcall','rawequal','rawget','getmetatable','setmetatable','print','warn','time','tick','wait','typeof','require','game','workspace','Enum','Instance','Vector3','CFrame','Color3','UDim2','TweenInfo'}
  for _,name in ipairs(names) do env[name]=_G[name] end
  for _,name in ipairs({'math','string','table','utf8','coroutine','task'}) do
    local copy={}; for k,v in pairs(_G[name] or {}) do copy[k]=v end;env[name]=copy
  end
  env.rawset=__safeRawset
  env._G=env
  return env
end
function __launch(source, name, scriptObject, realm)
  local env=__userEnvironment(scriptObject)
  local fn,err=load(source,'@'..name,'t',env)
  if not fn then __log('error',name,err); return end
  local co=coroutine.create(fn);realms[co]=realm or defaultRealm;add(co,name,0)
end
`;
