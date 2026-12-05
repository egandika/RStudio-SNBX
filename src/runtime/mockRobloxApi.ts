import { RUNTIME_CAPABILITIES } from "./runtimeCapabilities";
import type { LuaEngine as WasmoonEngine } from "wasmoon";
import {
  CFrame,
  Color3,
  Enum,
  EnumItem,
  EnumType,
  Signal,
  UDim2,
  Vector3,
} from "./datatypes";
import { DataModel, Instance, RBXInstance, ModuleScript, Players, Player, RemoteEvent, LuaSourceContainer, StructuredDataBudget, InstanceCreationBudget, withInstanceCreationBudget } from "./instance";
import { preprocessLuau } from "./luauPreprocessor";

export interface BridgeHost {
  clientMode?: boolean;
  realm?:()=>"server"|"client";
  maxScriptDataBytes?:number;
  allocationLimits?:{instances:number;tweens:number;tagNames:number;tagAssociations:number};
  enqueue(callback: number, args: unknown[],realm?:"server"|"client"): void;
  moduleSource(module: ModuleScript): string;
}
export class TweenInfoValue {
  constructor(
    readonly Time: number,
    readonly EasingStyle: EnumItem,
    readonly EasingDirection: EnumItem,
    readonly RepeatCount: number,
    readonly Reverses: boolean,
    readonly DelayTime: number,
  ) { Object.freeze(this); }
}

class Tween {
  readonly Completed = new Signal<[EnumItem]>();
  PlaybackState = Enum.PlaybackState.Begin;
  private elapsed = 0;
  private cycle = 0;
  private initial: Record<string, unknown> = {};
  constructor(
    private target: Record<string, unknown>,
    readonly info: TweenInfoValue,
    private goals: Record<string, unknown>,
  ) {}
  Play(): void {
    if (this.PlaybackState !== Enum.PlaybackState.Paused) {
      this.elapsed = -this.info.DelayTime;
      this.cycle = 0;
      this.initial = {};
      for (const key of Object.keys(this.goals))
        this.initial[key] = this.target[key];
    }
    this.PlaybackState = Enum.PlaybackState.Playing;
  }
  Pause(): void {
    if (this.PlaybackState === Enum.PlaybackState.Playing) this.PlaybackState = Enum.PlaybackState.Paused;
  }
  Cancel(): void {
    this.PlaybackState = Enum.PlaybackState.Cancelled;
    this.elapsed = 0;
    this.Completed.Fire(Enum.PlaybackState.Cancelled);
  }
  update(dt: number): void {
    if (this.PlaybackState !== Enum.PlaybackState.Playing) return;
    this.elapsed += dt;
    if (this.elapsed < 0) return;
    const duration = Math.max(0, this.info.Time);
    const progress = duration === 0 ? 1 : Math.min(1, this.elapsed / duration);
    let alpha = progress;
    const ease = (x: number): number => {
      switch (this.info.EasingStyle.Name) {
        case "Quad":
          return x * x;
        case "Quart": return x ** 4;
        case "Quint": return x ** 5;
        case "Exponential": return x === 0 ? 0 : 2 ** (10 * x - 10);
        case "Circular": return 1 - Math.sqrt(1 - x * x);
        case "Back": return 2.70158*x*x*x - 1.70158*x*x;
        case "Elastic": return x === 0 || x === 1 ? x : -(2 ** (10*x-10))*Math.sin((x*10-10.75)*(2*Math.PI/3));
        case "Bounce": {
          const bounce = (v:number):number => {const n=7.5625,d=2.75;if(v<1/d)return n*v*v;if(v<2/d){v-=1.5/d;return n*v*v+.75;}if(v<2.5/d){v-=2.25/d;return n*v*v+.9375;}v-=2.625/d;return n*v*v+.984375;};
          return 1-bounce(1-x);
        }
        case "Cubic":
          return x * x * x;
        case "Sine":
          return 1 - Math.cos((x * Math.PI) / 2);
        default:
          return x;
      }
    };
    alpha =
      this.info.EasingDirection.Name === "In"
        ? ease(alpha)
        : this.info.EasingDirection.Name === "InOut"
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
        this.PlaybackState = Enum.PlaybackState.Completed;
        this.Completed.Fire(Enum.PlaybackState.Completed);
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
  private readonly dataBudget:StructuredDataBudget;
  private readonly instanceBudget:InstanceCreationBudget;
  private readonly allocationLimits:{instances:number;tweens:number;tagNames:number;tagAssociations:number};
  private tweenCount=0;
  private tagAssociationCount=0;
  private allocationLimitHits=0;
  getAllocationSnapshot() {
    return {data:{used:this.dataBudget.used,limit:this.dataBudget.limit,limitHits:this.dataBudget.limitHits},instances:{used:this.instanceBudget.used,limit:this.instanceBudget.limit},tweens:{used:this.tweenCount,limit:this.allocationLimits.tweens},tagNames:{used:this.tags.size,limit:this.allocationLimits.tagNames},tagAssociations:{used:this.tagAssociationCount,limit:this.allocationLimits.tagAssociations},limitHits:this.instanceBudget.limitHits+this.allocationLimitHits+this.dataBudget.limitHits};
  }
  private allocationCheck(condition:boolean,message:string):void {
    if(!condition){this.allocationLimitHits++;throw new Error(`${message} resource limit exceeded`);}
  }
  private scope<T>(operation:()=>T):T {return withInstanceCreationBudget(this.instanceBudget,operation,this.dataBudget);}
  private validateTag(tag:string):void {
    if(typeof tag!=='string')throw new Error('Tag must be a string');
    this.allocationCheck(new TextEncoder().encode(tag).byteLength<=RUNTIME_CAPABILITIES.limits.tagNameBytes,'Tag name');
  }
  readonly RunService = {
    Heartbeat: new Signal<[number]>(),
    Stepped: new Signal<[number, number]>(),
    RenderStepped: new Signal<[number]>(),
    IsServer: () => this.realm() === "server",
    IsClient: () => this.realm() === "client",
    IsStudio: () => true,
  };
  private services: Record<string, unknown>;
  constructor(
    readonly game: DataModel,
    private host: BridgeHost,
  ) {
    const defaults=RUNTIME_CAPABILITIES.limits;
    if(host.maxScriptDataBytes!==undefined&&(!Number.isSafeInteger(host.maxScriptDataBytes)||host.maxScriptDataBytes<1||host.maxScriptDataBytes>defaults.scriptDataBytes))throw new Error("Invalid bridge data budget");
    this.dataBudget=new StructuredDataBudget(host.maxScriptDataBytes??defaults.scriptDataBytes);
    this.allocationLimits=host.allocationLimits??{instances:defaults.scriptInstances,tweens:defaults.tweens,tagNames:defaults.tagNames,tagAssociations:defaults.tagAssociations};
    for(const key of ['instances','tweens','tagNames','tagAssociations'] as const) {
      const maximum=key==='instances'?defaults.scriptInstances:defaults[key];
      if(!Number.isSafeInteger(this.allocationLimits[key])||this.allocationLimits[key]<1||this.allocationLimits[key]>maximum)throw new Error('Invalid bridge allocation limit');
    }
    this.instanceBudget=new InstanceCreationBudget(this.allocationLimits.instances);
    this.services = {
      RunService: this.RunService,
      TweenService: {
        Create: (
          target: Record<string, unknown>,
          info: TweenInfoValue,
          goals: Record<string, unknown>,
        ) => {
          if(!(target instanceof RBXInstance)||!(info instanceof TweenInfoValue)||!goals||typeof goals!=='object'||Array.isArray(goals))throw new Error('TweenService expects Instance, TweenInfo and goal table');
          this.allocationCheck(this.tweenCount<this.allocationLimits.tweens,'Tween allocation');
          this.allocationCheck(Object.keys(goals).length<=RUNTIME_CAPABILITIES.limits.tweenGoals,'Tween goals');
          for (const [key, goal] of Object.entries(goals)) {
            this.checkKey(key);
            if(typeof goal==='number'&&!Number.isFinite(goal))throw new Error('Tween goals must be finite');
            const from = target[key];
            if (
              !(typeof from === "number" && typeof goal === "number") &&
              !(from instanceof Vector3 && goal instanceof Vector3) &&
              !(from instanceof Color3 && goal instanceof Color3)
            )
              throw new Error(`Cannot tween property ${key}`);
          }
          this.tweenCount++;
          const tween = new Tween(target, info, goals);
          this.tweens.add(tween);
          return tween;
        },
      },
      CollectionService: {
        AddTag: (instance: RBXInstance, tag: string) => {
          if(!(instance instanceof RBXInstance)||instance.IsDestroyed())throw new Error('Tag target must be a live Instance');
          this.validateTag(tag);
          if(this.tags.get(tag)?.has(instance))return;
          this.allocationCheck(this.tags.has(tag)||this.tags.size<this.allocationLimits.tagNames,'Tag names');
          this.allocationCheck(this.tagAssociationCount<this.allocationLimits.tagAssociations,'Tag associations');
          if (!this.tags.has(tag)) this.tags.set(tag, new Set());
          this.tags.get(tag)!.add(instance);this.tagAssociationCount++;
        },
        RemoveTag: (instance: RBXInstance, tag: string) => {
          this.validateTag(tag);
          const set=this.tags.get(tag);
          if(set?.delete(instance))this.tagAssociationCount--;
          if(set?.size===0)this.tags.delete(tag);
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
    this.tagAssociationCount=0;
    this.objects.clear();
    this.ids.clear();
  }
  private realm():"server"|"client" {return this.host.realm?.()??(this.host.clientMode?'client':'server');}
  private hidden(value:unknown):boolean {return this.realm()==='client'&&value instanceof RBXInstance&&(value.ClassName==='ServerScriptService'||(()=>{let n:RBXInstance|null=value;while(n){if(n.ClassName==='ServerScriptService')return true;n=n.Parent;}return false;})());}
  private isValueTable(value:object):boolean {
    let count=0;
    for(const key in value)if(Object.prototype.hasOwnProperty.call(value,key)){
      this.dataBudget.check(++count<=4096);
      const d=Object.getOwnPropertyDescriptor(value,key)!;
      if(!('value' in d))return false;
      if(typeof d.value==='function'||d.value instanceof Signal)return false;
    }
    return true;
  }
  reference(value: unknown,depth=0): string {
    if(depth===0&&(typeof value==='string'||Array.isArray(value)))this.dataBudget.measure(value,RUNTIME_CAPABILITIES.limits.transferBytes);
    if (value === undefined || value === null || this.hidden(value)) return "nil";
    if (typeof value === "string") return this.quote(value);
    if (typeof value === "boolean") return String(value);
    if (typeof value === "number")
      return Number.isFinite(value) ? String(value) : "0";
    if (Array.isArray(value))
      return `{${value.map((v) => this.reference(v,depth+1)).join(",")}}`;
    if (
      typeof value === "object" &&
      Object.getPrototypeOf(value) === Object.prototype &&
      this.isValueTable(value)
    ) {
      if(depth===0)this.dataBudget.measure(value,RUNTIME_CAPABILITIES.limits.transferBytes);
      return `{${Object.entries(value)
        .map(([k, v]) => `[${this.quote(k)}]=${this.reference(v,depth+1)}`)
        .join(",")}}`;
    }
    let id = this.ids.get(value);
    if (!id) {
      this.allocationCheck(this.objects.size<RUNTIME_CAPABILITIES.limits.bridgeHandles,"Bridge handle");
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
  private decode(value: unknown,depth=0): any {
    if(depth===0)this.dataBudget.measure(value,RUNTIME_CAPABILITIES.limits.transferBytes);
    // Literal @-prefixed strings are escaped by Lua; only internal handles use a single @.
    if (typeof value === "string" && value.startsWith("@@"))
      return value.slice(1);
    if (typeof value === "string" && /^@rbx:\d+$/.test(value))
      return this.objects.get(Number(value.slice(5)));
    if (Array.isArray(value)) return value.map((v) => this.decode(v,depth+1));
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
          this.decode((value as Record<string, unknown>)[String(i + 1)],depth+1),
        );
      }
      return Object.fromEntries(entries.map(([k, v]) => [k, this.decode(v,depth+1)]));
    }
    return value;
  }
  private checkKey(key: string): void {
    if (
      typeof key !== "string" ||
      key.startsWith("_") ||
      ["constructor", "prototype"].includes(key)
    )
      throw new Error("Internal JavaScript members are not Roblox API");
  }
  install(lua: WasmoonEngine): void {
    lua.global.set("__rbx_data_limit",()=>this.dataBudget.check(false));
    lua.global.set("__rbx_get", (id: number, key: string) => {
      this.checkKey(key);
      // Accessors such as Vector3.Unit allocate before reference() sees the value.
      // Fail closed at saturation, including scalar reads, rather than invoke them.
      this.allocationCheck(this.objects.size<RUNTIME_CAPABILITIES.limits.bridgeHandles,"Bridge handle");
      const object = this.objects.get(id) as any;
      if (object instanceof Signal && !["Connect", "Once", "Wait"].includes(key))
        throw new Error(`${key} is not a member of RBXScriptSignal`);
      if(object instanceof Tween&&!["Play","Pause","Cancel","Completed","PlaybackState"].includes(key))throw new Error(`${key} is not a Tween member`);
      if(object instanceof LuaSourceContainer&&key==='Source')throw new Error('Source requires editor/plugin capability, not a game script');
      if(this.hidden(object)||this.realm()==='client'&&object===this.game&&key==='ServerScriptService')throw new Error('Server-only container is not available to a Client script');
      if(object instanceof Players&&key==='LocalPlayer'&&this.realm()==='server')return 'nil';
      if(object instanceof RemoteEvent&&(key==='OnServerEvent'&&this.realm()!=='server'||key==='OnClientEvent'&&this.realm()!=='client'))throw new Error('RemoteEvent signal is not available in this execution realm');
      const value = key in object ? this.scope(()=>object[key]) :
        (object instanceof RBXInstance ? object.FindFirstChild(key) : undefined);
      if (object instanceof RBXInstance && !(key in object) && value === undefined)
        throw new Error(`${key} is not a valid member of ${object.ClassName} "${object.Name}"`);
      return typeof value === "function" ? "__method" : this.reference(value);
    });
    lua.global.set("__rbx_set", (id: number, key: string, value: unknown) => {
      this.checkKey(key);
      const object = this.objects.get(id) as any;
      if (
        object instanceof Signal ||
        object instanceof Vector3 ||
        object instanceof CFrame ||
        object instanceof Color3 ||
        object instanceof UDim2 ||
        object instanceof EnumItem ||
        object instanceof EnumType ||
        Object.isFrozen(object) ||
        ["Id", "ClassName"].includes(key)
      )
        throw new Error(`${key} is read only`);
      if(object instanceof LuaSourceContainer&&key==='Source')throw new Error('Source requires editor/plugin capability, not a game script');
      if(this.hidden(object)||object instanceof Player&&['UserId','Character'].includes(key)||object instanceof Players&&(key==='LocalPlayer'||['CharacterAutoLoads','RespawnTime'].includes(key)&&this.realm()==='client'))throw new Error('Property is not writable from this execution realm');
      const decoded = this.decode(value);
      if (object instanceof RBXInstance) {
        let descriptor: PropertyDescriptor | undefined;
        for (
          let proto = Object.getPrototypeOf(object);
          proto && !descriptor;
          proto = Object.getPrototypeOf(proto)
        )
          descriptor = Object.getOwnPropertyDescriptor(proto, key);
        if (!descriptor?.set)
          throw new Error(`${key} is not a writable Roblox property`);
        const current = (object as unknown as Record<string, unknown>)[key];
        if (current === null || current instanceof RBXInstance) {
          if (
            decoded !== null &&
            decoded !== undefined &&
            !(decoded instanceof RBXInstance)
          )
            throw new Error(`${key} expects an Instance or nil`);
        } else if (typeof current === "object") {
          if (!decoded || decoded.constructor !== current.constructor)
            throw new Error(`Invalid datatype for ${key}`);
        } else if (
          typeof decoded !== typeof current ||
          (typeof decoded === "number" && !Number.isFinite(decoded))
        )
          throw new Error(`Invalid value for ${key}`);
      }
      if(!(object instanceof RBXInstance))throw new Error(`${key} is read only`);
      if(typeof decoded==='string')this.dataBudget.charge(decoded,key==='Source'?256*1024+32:this.dataBudget.perValueBytes);
      this.scope(()=>{(object as unknown as Record<string,unknown>)[key] = decoded;});
    });
    lua.global.set(
      "__rbx_call",
      (id: number, key: string, ...args: unknown[]) => {
        this.checkKey(key);
        const object = this.objects.get(id) as any;
        if(this.hidden(object)||object===this.game&&key==='GetService'&&args[0]==='ServerScriptService'&&this.realm()==='client')throw new Error('Server-only container is not available to a Client script');
        if(object instanceof RemoteEvent&&(key==='FireServer'&&this.realm()!=='client'||['FireClient','FireAllClients'].includes(key)&&this.realm()!=='server'))throw new Error('RemoteEvent method requires the opposite execution realm');
        if(object instanceof Player&&['LoadCharacter','LoadCharacterAsync'].includes(key)&&this.realm()!=='server')throw new Error('Character loading requires Server context');
        if (object instanceof Signal) throw new Error("Engine signals cannot be invoked by scripts");
        this.allocationCheck(this.objects.size<RUNTIME_CAPABILITIES.limits.bridgeHandles,"Bridge handle");
        this.dataBudget.check(args.length<=64);
        this.dataBudget.measure(args,RUNTIME_CAPABILITIES.limits.transferBytes);
        const decoded = args.map((a) => this.decode(a,1));
        if (
          object === this.game &&
          key === "GetService" &&
          this.services[String(decoded[0])]
        )
          return this.reference(this.services[String(decoded[0])]);
        if(object instanceof Tween&&!["Play","Pause","Cancel"].includes(key))throw new Error(`${key} is not a Tween method`);
        let result = this.scope(()=>object[key](...decoded));
        if(this.realm()==='client'&&Array.isArray(result)&&['GetChildren','GetDescendants'].includes(key))result=result.filter((v:unknown)=>!this.hidden(v));
        if(this.hidden(result))return "nil";
        if (object instanceof CFrame && key === "ToEulerAnglesXYZ")
          return this.reference([result.X, result.Y, result.Z]);
        return this.reference(result);
      },
    );
    lua.global.set("__rbx_tupleSize", (id: number, key: string) => {
      const object = this.objects.get(id);
      return object instanceof CFrame
        ? key === "GetComponents" ? 12 : key === "ToEulerAnglesXYZ" ? 3 : 0
        : 0;
    });
    lua.global.set(
      "__rbx_subscribe",
      (id: number, callback: number, once: boolean) => {
        this.allocationCheck(this.objects.size<RUNTIME_CAPABILITIES.limits.bridgeHandles,"Bridge handle");
        if(this.connections.length>=RUNTIME_CAPABILITIES.limits.signalSubscriptions)throw new Error("Signal subscription resource limit exceeded");
        const signal = this.objects.get(id) as Signal<any[]>;
        const realm=this.realm();
        const fn = (...args: unknown[]) => this.host.enqueue(callback, args,realm);
        const connection = once ? signal.Once(fn) : signal.Connect(fn);
        this.connections.push(connection);
        return this.reference(connection);
      },
    );
    lua.global.set("__rbx_type", (id: number) => {
      const object = this.objects.get(id);
      if (object instanceof RBXInstance) return "Instance";
      if (object instanceof Signal) return "RBXScriptSignal";
      if (object instanceof TweenInfoValue) return "TweenInfo";
      return (object as object)?.constructor?.name ?? "table";
    });
    lua.global.set("__rbx_string", (id: number) => {
      const o = this.objects.get(id);
      return o instanceof RBXInstance ? o.Name : String(o);
    });
    lua.global.set("__rbx_op", (op: string, a: unknown, b: unknown) => {
      const x = this.decode(a),
        y = this.decode(b);
      if(op!=="eq")this.allocationCheck(this.objects.size<RUNTIME_CAPABILITIES.limits.bridgeHandles,"Bridge handle");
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
      Instance: { new: (...args: Parameters<typeof Instance.new>) => {
        this.allocationCheck(this.objects.size<RUNTIME_CAPABILITIES.limits.bridgeHandles,"Bridge handle");
        return this.scope(()=>Instance.new(...args));
      } },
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
          style: EnumItem = Enum.EasingStyle.Quad,
          direction: EnumItem = Enum.EasingDirection.Out,
          RepeatCount = 0,
          Reverses = false,
          DelayTime = 0,
        ) => {
          if (!(style instanceof EnumItem) || style.EnumType !== Enum.EasingStyle)
            throw new Error("TweenInfo expects Enum.EasingStyle");
          if (!(direction instanceof EnumItem) || direction.EnumType !== Enum.EasingDirection)
            throw new Error("TweenInfo expects Enum.EasingDirection");
          if (![Time,RepeatCount,DelayTime].every(n => typeof n === "number" && Number.isFinite(n)) || Time < 0 || DelayTime < 0 || !Number.isInteger(RepeatCount) || RepeatCount < -1 || typeof Reverses !== "boolean")
            throw new Error("Invalid TweenInfo parameters");
          return new TweenInfoValue(Time,style,direction,RepeatCount,Reverses,DelayTime);
        },
      },
    };
    // Static constructors use dot syntax, unlike methods on object instances.
    for (const [name, value] of Object.entries(constructors))
      lua.doStringSync(
        `${name} = ${this.reference(value)}; __statics[${name}] = true`,
      );
    lua.doStringSync(
      `game = ${this.reference(this.game)}; workspace = ${this.reference(this.game.Workspace)}; Enum = ${this.reference(Enum)}`,
    );
  }
}

const BRIDGE_LUA = `
local cache = setmetatable({}, {__mode = 'v'})
local objectIds=setmetatable({}, {__mode='k'})
function __safeRawset(object,key,value) assert(not objectIds[object], 'Cannot rawset a bridge object'); return rawset(object,key,value) end
__statics = setmetatable({}, {__mode = 'k'})
local callbacks, nextCallback = {}, 0
local function dataGuard(ok) if not ok then __rbx_data_limit() end end
local function encode(v,state,depth)
  state=state or {seen={},entries=0,bytes=32};depth=depth or 0
  dataGuard(depth<=24)
  local kind=type(v)
  if kind=='string' then
    state.bytes=state.bytes+#v+17;dataGuard(state.bytes<=524288)
    if string.sub(v,1,1)=='@' then return '@'..v end
    return v
  end
  if kind=='table' then
    if objectIds[v] then state.bytes=state.bytes+64;dataGuard(state.bytes<=524288);return '@rbx:'..objectIds[v] end
    dataGuard(not state.seen[v]);state.seen[v]=true
    state.bytes=state.bytes+32;dataGuard(state.bytes<=524288)
    local result={}
    for k,x in pairs(v) do
      local keyType=type(k)
      assert(keyType=='string' or (keyType=='number' and k==k and math.abs(k)<math.huge),'Unsupported structured table key')
      state.entries=state.entries+1;state.bytes=state.bytes+32+#tostring(k)
      dataGuard(state.entries<=4096 and state.bytes<=524288)
      result[k]=encode(x,state,depth+1)
    end
    state.seen[v]=nil;return result
  end
  state.bytes=state.bytes+8;dataGuard(state.bytes<=524288)
  return v
end
local function decode(s) return assert(load('return ' .. s, '=bridge', 't', _G))() end
local function invoke(id, key, ...)
  local args = table.pack(...);dataGuard(args.n<=64)
  local state={seen={},entries=0,bytes=32}
  for i=1,args.n do args[i] = encode(args[i],state,1) end
  local result=decode(__rbx_call(id, key, table.unpack(args, 1, args.n)))
  local tupleSize=__rbx_tupleSize(id,key)
  if tupleSize>0 then return table.unpack(result,1,tupleSize) end
  return result
end
local mt = {__metatable="Locked bridge object"}
function __wrap(id)
  if cache[id] then return cache[id] end
  local o = setmetatable({}, mt); objectIds[o]=id; cache[id] = o; return o
end
function mt.__index(o, k)
  if k == 'Connect' or k == 'Once' then
    if __rbx_type(objectIds[o]) == 'RBXScriptSignal' then
      return function(_, fn)
        assert(type(fn) == 'function', 'callback must be a function')
        nextCallback = nextCallback + 1; callbacks[nextCallback] = {fn=fn, context=__context(), realm=__executionRealm(), once=k=='Once'}
        return decode(__rbx_subscribe(objectIds[o], nextCallback, k=='Once'))
      end
    end
  end
  if k == 'Wait' and __rbx_type(objectIds[o]) == 'RBXScriptSignal' then
    return function() return coroutine.yield({signal=o}) end
  end
  if k == 'WaitForChild' and __rbx_type(objectIds[o]) == 'Instance' then
    return function(_, name, timeout)
      local start=time()
      repeat local child=o:FindFirstChild(name); if child then return child end
        if timeout and time()-start>=timeout then return nil end
        task.wait()
      until false
    end
  end
  local v = __rbx_get(objectIds[o], k)
  if v == '__method' then
    return function(...)
      local args = table.pack(...)
      if not __statics[o] then assert(args[1] == o, 'Use colon syntax for methods'); table.remove(args, 1); args.n=args.n-1 end
      return invoke(objectIds[o], k, table.unpack(args,1,args.n))
    end
  end
  return decode(v)
end
function mt.__newindex(o,k,v) __rbx_set(objectIds[o],k,encode(v)) end
function mt.__tostring(o) return __rbx_string(objectIds[o]) end
for _,op in ipairs({'add','sub','mul','eq'}) do
  mt['__'..op] = function(a,b) return decode(__rbx_op(op, encode(a), encode(b))) end
end
function typeof(v) if type(v)=='table' and objectIds[v] then return __rbx_type(objectIds[v]) end return type(v) end
function __dispatch(id, ...)
  local cb=callbacks[id]; if not cb then return end
  if cb.once then callbacks[id]=nil end
  __schedule(cb.fn, cb.context, cb.realm, ...)
end
local moduleRealms, loadingRealms = {server={},client={}}, {server={},client={}}
function require(module)
  assert(typeof(module)=='Instance' and module:IsA('ModuleScript'), 'require expects ModuleScript')
  local id=objectIds[module]
  local modules,loading=moduleRealms[__executionRealm()],loadingRealms[__executionRealm()]
  if modules[id] ~= nil then return modules[id] end
  local owner=coroutine.running()
  assert(loading[id]~=owner, 'Circular ModuleScript require: '..module.Name)
  while loading[id] do task.wait() end
  if modules[id]~=nil then return modules[id] end
  loading[id]=owner
  local env=__userEnvironment(module)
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
