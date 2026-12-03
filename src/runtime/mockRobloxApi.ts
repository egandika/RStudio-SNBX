import type { LuaEngine as WasmoonEngine } from "wasmoon";
import { CFrame, Color3, Enum, Signal, UDim2, Vector3 } from "./datatypes";
import { DataModel, Instance, RBXInstance, ModuleScript } from "./instance";
import { preprocessLuau } from "./luauPreprocessor";

export interface BridgeHost {
  clientMode?: boolean;
  enqueue(callback: number, args: unknown[]): void;
  moduleSource(module: ModuleScript): string;
}
export interface TweenInfoValue {
  Time: number;
  EasingStyle: string;
  EasingDirection: string;
  RepeatCount: number;
  Reverses: boolean;
  DelayTime: number;
}
class Tween {
  readonly Completed = new Signal<[string]>();
  PlaybackState = "Begin";
  private elapsed = 0;
  private cycle = 0;
  private initial: Record<string, unknown> = {};
  constructor(
    private target: Record<string, unknown>,
    readonly info: TweenInfoValue,
    private goals: Record<string, unknown>,
  ) {}
  Play(): void {
    if (this.PlaybackState !== "Paused") {
      this.elapsed = -this.info.DelayTime;
      this.cycle = 0;
      this.initial = {};
      for (const key of Object.keys(this.goals))
        this.initial[key] = this.target[key];
    }
    this.PlaybackState = "Playing";
  }
  Pause(): void {
    if (this.PlaybackState === "Playing") this.PlaybackState = "Paused";
  }
  Cancel(): void {
    this.PlaybackState = "Cancelled";
    this.elapsed = 0;
    this.Completed.Fire("Cancelled");
  }
  update(dt: number): void {
    if (this.PlaybackState !== "Playing") return;
    this.elapsed += dt;
    if (this.elapsed < 0) return;
    const duration = Math.max(0, this.info.Time);
    const progress = duration === 0 ? 1 : Math.min(1, this.elapsed / duration);
    let alpha = progress;
    const ease = (x: number): number => {
      switch (this.info.EasingStyle) {
        case "Quad":
          return x * x;
        case "Cubic":
          return x * x * x;
        case "Sine":
          return 1 - Math.cos((x * Math.PI) / 2);
        default:
          return x;
      }
    };
    alpha =
      this.info.EasingDirection === "In"
        ? ease(alpha)
        : this.info.EasingDirection === "InOut"
          ? alpha < 0.5
            ? ease(alpha * 2) / 2
            : 1 - ease((1 - alpha) * 2) / 2
          : 1 - ease(1 - alpha);
    if (this.info.Reverses && this.cycle % 2 === 1) alpha = 1 - alpha;
    for (const [key, goal] of Object.entries(this.goals)) {
      const from = this.initial[key];
      if (typeof from === "number" && typeof goal === "number")
        this.target[key] = from + (goal - from) * alpha;
      else if (from instanceof Vector3 && goal instanceof Vector3)
        this.target[key] = from.Lerp(goal, alpha);
      else if (from instanceof Color3 && goal instanceof Color3)
        this.target[key] = new Color3(
          from.R + (goal.R - from.R) * alpha,
          from.G + (goal.G - from.G) * alpha,
          from.B + (goal.B - from.B) * alpha,
        );
    }
    if (progress === 1) {
      this.cycle++;
      const cycles = (this.info.RepeatCount + 1) * (this.info.Reverses ? 2 : 1);
      if (this.info.RepeatCount < 0 || this.cycle < cycles) this.elapsed = 0;
      else {
        this.PlaybackState = "Completed";
        this.Completed.Fire("Completed");
      }
    }
  }
}

/** All object access crosses an explicit handle boundary, never a Wasmoon JS proxy. */
export class MockRobloxApi {
  private objects = new Map<number, unknown>();
  private ids = new Map<unknown, number>();
  private nextId = 0;
  private connections: { Disconnect(): void }[] = [];
  private tweens = new Set<Tween>();
  private tags = new Map<string, Set<RBXInstance>>();
  readonly RunService = {
    Heartbeat: new Signal<[number]>(),
    Stepped: new Signal<[number, number]>(),
    RenderStepped: new Signal<[number]>(),
    IsServer: () => !this.host.clientMode,
    IsClient: () => !!this.host.clientMode,
    IsStudio: () => true,
  };
  private services: Record<string, unknown>;
  constructor(
    readonly game: DataModel,
    private host: BridgeHost,
  ) {
    this.services = {
      RunService: this.RunService,
      TweenService: {
        Create: (
          target: Record<string, unknown>,
          info: TweenInfoValue,
          goals: Record<string, unknown>,
        ) => {
          for (const [key, goal] of Object.entries(goals)) {
            const from = target[key];
            if (
              !(typeof from === "number" && typeof goal === "number") &&
              !(from instanceof Vector3 && goal instanceof Vector3) &&
              !(from instanceof Color3 && goal instanceof Color3)
            )
              throw new Error(`Cannot tween property ${key}`);
          }
          const tween = new Tween(target, info, goals);
          this.tweens.add(tween);
          return tween;
        },
      },
      CollectionService: {
        AddTag: (instance: RBXInstance, tag: string) => {
          if (!this.tags.has(tag)) this.tags.set(tag, new Set());
          this.tags.get(tag)!.add(instance);
        },
        RemoveTag: (instance: RBXInstance, tag: string) => {
          this.tags.get(tag)?.delete(instance);
        },
        HasTag: (instance: RBXInstance, tag: string) =>
          this.tags.get(tag)?.has(instance) ?? false,
        GetTagged: (tag: string) =>
          [...(this.tags.get(tag) ?? [])].filter((i) => !i.IsDestroyed()),
      },
    };
  }
  step(dt: number, elapsed: number): void {
    this.RunService.Stepped.Fire(elapsed, dt);
    for (const tween of this.tweens) tween.update(dt);
    this.RunService.Heartbeat.Fire(dt);
    this.RunService.RenderStepped.Fire(dt);
  }
  dispose(): void {
    for (const c of this.connections) c.Disconnect();
    this.connections = [];
    this.tweens.clear();
    this.tags.clear();
    this.objects.clear();
    this.ids.clear();
  }
  reference(value: unknown): string {
    if (value === undefined || value === null) return "nil";
    if (typeof value === "string") return this.quote(value);
    if (typeof value === "boolean") return String(value);
    if (typeof value === "number")
      return Number.isFinite(value) ? String(value) : "0";
    if (Array.isArray(value))
      return `{${value.map((v) => this.reference(v)).join(",")}}`;
    if (
      typeof value === "object" &&
      Object.getPrototypeOf(value) === Object.prototype &&
      !Object.values(value).some(
        (v) => typeof v === "function" || v instanceof Signal,
      )
    ) {
      return `{${Object.entries(value)
        .map(([k, v]) => `[${this.quote(k)}]=${this.reference(v)}`)
        .join(",")}}`;
    }
    let id = this.ids.get(value);
    if (!id) {
      id = ++this.nextId;
      this.ids.set(value, id);
      this.objects.set(id, value);
    }
    return `__wrap(${id})`;
  }
  private quote(value: string): string {
    return (
      '"' +
      value.replace(/[\\"\x00-\x1f]/g, (c) =>
        c === "\\"
          ? "\\\\"
          : c === '"'
            ? '\\"'
            : `\\${c.charCodeAt(0).toString().padStart(3, "0")}`,
      ) +
      '"'
    );
  }
  private decode(value: unknown): any {
    if (typeof value === "string" && /^@rbx:\d+$/.test(value))
      return this.objects.get(Number(value.slice(5)));
    if (Array.isArray(value)) return value.map((v) => this.decode(v));
    if (value && typeof value === "object") {
      const entries = Object.entries(value);
      // Wasmoon converts Lua sequence tables to objects with one-based keys.
      if (
        entries.length > 0 &&
        entries.every(([key]) => /^[1-9]\d*$/.test(key)) &&
        entries.every((_, i) =>
          Object.prototype.hasOwnProperty.call(value, String(i + 1)),
        )
      ) {
        return Array.from({ length: entries.length }, (_, i) =>
          this.decode((value as Record<string, unknown>)[String(i + 1)]),
        );
      }
      return Object.fromEntries(entries.map(([k, v]) => [k, this.decode(v)]));
    }
    return value;
  }
  install(lua: WasmoonEngine): void {
    lua.global.set("__rbx_get", (id: number, key: string) => {
      const object = this.objects.get(id) as any;
      const value =
        object[key] ??
        (object instanceof RBXInstance
          ? object.FindFirstChild(key)
          : undefined);
      return typeof value === "function" ? "__method" : this.reference(value);
    });
    lua.global.set("__rbx_set", (id: number, key: string, value: unknown) => {
      const object = this.objects.get(id) as any;
      if (
        object instanceof Vector3 ||
        object instanceof CFrame ||
        object instanceof Color3 ||
        object instanceof UDim2 ||
        ["Id", "ClassName"].includes(key)
      )
        throw new Error(`${key} is read only`);
      object[key] = this.decode(value);
    });
    lua.global.set(
      "__rbx_call",
      (id: number, key: string, ...args: unknown[]) => {
        const object = this.objects.get(id) as any;
        const decoded = args.map((a) => this.decode(a));
        if (
          object === this.game &&
          key === "GetService" &&
          this.services[String(decoded[0])]
        )
          return this.reference(this.services[String(decoded[0])]);
        return this.reference(object[key](...decoded));
      },
    );
    lua.global.set(
      "__rbx_subscribe",
      (id: number, callback: number, once: boolean) => {
        const signal = this.objects.get(id) as Signal<any[]>;
        const fn = (...args: unknown[]) => this.host.enqueue(callback, args);
        const connection = once ? signal.Once(fn) : signal.Connect(fn);
        this.connections.push(connection);
        return this.reference(connection);
      },
    );
    lua.global.set("__rbx_type", (id: number) => {
      const object = this.objects.get(id);
      if (object instanceof RBXInstance) return "Instance";
      if (object instanceof Signal) return "RBXScriptSignal";
      return (object as object)?.constructor?.name ?? "table";
    });
    lua.global.set("__rbx_string", (id: number) => {
      const o = this.objects.get(id);
      return o instanceof RBXInstance ? o.Name : String(o);
    });
    lua.global.set("__rbx_op", (op: string, a: unknown, b: unknown) => {
      const x = this.decode(a),
        y = this.decode(b);
      if (x instanceof Vector3) {
        if (op === "add") return this.reference(x.add(y));
        if (op === "sub") return this.reference(x.sub(y));
        if (op === "mul")
          return this.reference(
            typeof y === "number"
              ? new Vector3(x.X * y, x.Y * y, x.Z * y)
              : new Vector3(x.X * y.X, x.Y * y.Y, x.Z * y.Z),
          );
        if (op === "eq")
          return x.X === y?.X && x.Y === y?.Y && x.Z === y?.Z
            ? "true"
            : "false";
      }
      if (typeof x === "number" && y instanceof Vector3 && op === "mul")
        return this.reference(new Vector3(y.X * x, y.Y * x, y.Z * x));
      if (x instanceof Color3 && y instanceof Color3 && op === "eq")
        return String(x.R === y.R && x.G === y.G && x.B === y.B);
      if (x instanceof CFrame) {
        if (y instanceof CFrame && op === "mul")
          return this.reference(x.mul(y));
        if (y instanceof Vector3 && op === "mul")
          return this.reference(x.PointToWorldSpace(y));
        if (y instanceof Vector3 && (op === "add" || op === "sub"))
          return this.reference(
            new CFrame(
              op === "add" ? x.Position.add(y) : x.Position.sub(y),
              x.Rotation,
            ),
          );
        if (y instanceof CFrame && op === "eq")
          return String(
            x.Position.FuzzyEquals(y.Position, 1e-10) &&
              x.Rotation.FuzzyEquals(y.Rotation, 1e-10),
          );
      }
      if (x instanceof UDim2 && y instanceof UDim2) {
        if (op === "add") return this.reference(x.Add(y));
        if (op === "sub") return this.reference(x.Sub(y));
        if (op === "eq")
          return String(
            x.X.Scale === y.X.Scale &&
              x.X.Offset === y.X.Offset &&
              x.Y.Scale === y.Y.Scale &&
              x.Y.Offset === y.Y.Offset,
          );
      }
      if (op === "eq") return String(x === y);
      throw new Error(`Unsupported ${op} operands`);
    });
    lua.global.set("__rbx_module", (id: number) => {
      const module = this.objects.get(id);
      if (!(module instanceof ModuleScript))
        throw new Error("require expects a ModuleScript");
      return this.host.moduleSource(module);
    });
    lua.doStringSync(BRIDGE_LUA);
    const constructors = {
      Instance: { new: Instance.new },
      Vector3: { new: Vector3.new, zero: Vector3.zero, one: Vector3.one },
      CFrame: { new: CFrame.new, Angles: CFrame.Angles, lookAt: CFrame.lookAt },
      Color3: {
        new: Color3.new,
        fromRGB: Color3.fromRGB,
        fromHex: Color3.fromHex,
      },
      UDim2: { new: UDim2.new },
      TweenInfo: {
        new: (
          Time = 1,
          style = "Quad",
          direction = "Out",
          RepeatCount = 0,
          Reverses = false,
          DelayTime = 0,
        ) => ({
          Time,
          EasingStyle:
            typeof style === "string"
              ? style
              : (style as { Name: string }).Name,
          EasingDirection:
            typeof direction === "string"
              ? direction
              : (direction as { Name: string }).Name,
          RepeatCount,
          Reverses,
          DelayTime,
        }),
      },
    };
    // Static constructors use dot syntax, unlike methods on object instances.
    for (const [name, value] of Object.entries(constructors))
      lua.doStringSync(
        `${name} = ${this.reference(value)}; __statics[${name}] = true`,
      );
    const extendedEnum = {
      ...Enum,
      EasingStyle: {
        Linear: "Linear",
        Quad: "Quad",
        Cubic: "Cubic",
        Sine: "Sine",
      },
      EasingDirection: { In: "In", Out: "Out", InOut: "InOut" },
      PlaybackState: { Completed: "Completed", Cancelled: "Cancelled" },
    };
    lua.doStringSync(
      `game = ${this.reference(this.game)}; workspace = ${this.reference(this.game.Workspace)}; Enum = ${this.reference(extendedEnum)}`,
    );
  }
}

const BRIDGE_LUA = `
local cache = setmetatable({}, {__mode = 'v'})
__statics = setmetatable({}, {__mode = 'k'})
local callbacks, nextCallback = {}, 0
local function encode(v)
  if type(v) == 'table' then
    if rawget(v, '__id') then return '@rbx:' .. v.__id end
    local t = {}; for k,x in pairs(v) do t[k] = encode(x) end; return t
  end
  return v
end
local function decode(s) return assert(load('return ' .. s, '=bridge', 't', _G))() end
local function invoke(id, key, ...)
  local args = table.pack(...); for i=1,args.n do args[i] = encode(args[i]) end
  return decode(__rbx_call(id, key, table.unpack(args, 1, args.n)))
end
local mt = {}
function __wrap(id)
  if cache[id] then return cache[id] end
  local o = setmetatable({__id=id}, mt); cache[id] = o; return o
end
function mt.__index(o, k)
  if k == 'Connect' or k == 'Once' then
    if __rbx_type(o.__id) == 'RBXScriptSignal' then
      return function(_, fn)
        assert(type(fn) == 'function', 'callback must be a function')
        nextCallback = nextCallback + 1; callbacks[nextCallback] = {fn=fn, context=__context(), once=k=='Once'}
        return decode(__rbx_subscribe(o.__id, nextCallback, k=='Once'))
      end
    end
  end
  if k == 'Wait' and __rbx_type(o.__id) == 'RBXScriptSignal' then
    return function() return coroutine.yield({signal=o}) end
  end
  if k == 'WaitForChild' and __rbx_type(o.__id) == 'Instance' then
    return function(_, name, timeout)
      local start=time()
      repeat local child=o:FindFirstChild(name); if child then return child end
        if timeout and time()-start>=timeout then return nil end
        task.wait()
      until false
    end
  end
  local v = __rbx_get(o.__id, k)
  if v == '__method' then
    return function(...)
      local args = table.pack(...)
      if not __statics[o] then assert(args[1] == o, 'Use colon syntax for methods'); table.remove(args, 1); args.n=args.n-1 end
      return invoke(o.__id, k, table.unpack(args,1,args.n))
    end
  end
  return decode(v)
end
function mt.__newindex(o,k,v) __rbx_set(o.__id,k,encode(v)) end
function mt.__tostring(o) return __rbx_string(o.__id) end
for _,op in ipairs({'add','sub','mul','eq'}) do
  mt['__'..op] = function(a,b) return decode(__rbx_op(op, encode(a), encode(b))) end
end
function typeof(v) if type(v)=='table' and rawget(v,'__id') then return __rbx_type(v.__id) end return type(v) end
function __dispatch(id, ...)
  local cb=callbacks[id]; if not cb then return end
  if cb.once then callbacks[id]=nil end
  __schedule(cb.fn, cb.context, ...)
end
local modules, loading = {}, {}
function require(module)
  assert(typeof(module)=='Instance' and module:IsA('ModuleScript'), 'require expects ModuleScript')
  local id=module.__id
  if modules[id] ~= nil then return modules[id] end
  local owner=coroutine.running()
  assert(loading[id]~=owner, 'Circular ModuleScript require: '..module.Name)
  while loading[id] do task.wait() end
  if modules[id]~=nil then return modules[id] end
  loading[id]=owner
  local env=setmetatable({script=module}, {__index=_G})
  local ok,result=pcall(function()
    local fn,err=load(__rbx_module(id), '@'..module:GetFullName(), 't', env)
    if not fn then error(err,0) end
    return fn()
  end)
  loading[id]=nil
  if not ok then error(result) end
  assert(result~=nil, 'ModuleScript must return a value')
  modules[id]=result
  return result
end
`;

export function moduleLuaSource(module: ModuleScript): string {
  return preprocessLuau(module.Source);
}
