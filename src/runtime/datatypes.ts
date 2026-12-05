/**
 * Core Roblox datatypes.
 *
 * Faithful TypeScript recreations of the value types that Roblox scripts use
 * every day: Signal (RBXScriptSignal), Vector3, CFrame, Color3, UDim/UDim2 and
 * Enum items. They are intentionally dependency free so the exact same code
 * can run in the browser, in a Web Worker, or in a headless test.
 */

// ---------------------------------------------------------------------------
// Signal
// ---------------------------------------------------------------------------

export interface RBXScriptConnection {
  /** True until Disconnect() (or a Once callback) has been invoked. */
  readonly Connected: boolean;
  /** Disconnects the callback from the signal. */
  Disconnect(): void;
}

type SignalCallback<T extends any[]> = (...args: T) => void;

interface ConnectionRecord<T extends any[]> {
  callback: SignalCallback<T>;
  once: boolean;
  connected: boolean;
  connection: RBXScriptConnection;
}

interface WaitingThread<T extends any[]> {
  resolve: (args: T) => void;
}

/**
 * Roblox-style signal.
 *
 * ```ts
 * const signal = new Signal<[player: string, score: number]>();
 * const conn = signal.Connect((player, score) => console.log(player, score));
 * signal.Fire("Alex", 10);
 * conn.Disconnect();
 * ```
 */
export class Signal<T extends any[] = []> {
  private _records: ConnectionRecord<T>[] = [];
  private _waiting: WaitingThread<T>[] = [];

  /** Connects a callback and returns a connection object. */
  Connect(callback: SignalCallback<T>): RBXScriptConnection {
    return this._connect(callback, false);
  }

  /** Connects a callback that is automatically disconnected after one fire. */
  Once(callback: SignalCallback<T>): RBXScriptConnection {
    return this._connect(callback, true);
  }

  /**
   * Yields until the signal is fired and resolves with the fired arguments.
   * Mirrors Roblox's `RBXScriptSignal:Wait()`.
   */
  Wait(): Promise<T> {
    return new Promise<T>((resolve) => {
      this._waiting.push({ resolve });
    });
  }

  /** Fires the signal, invoking every connected callback. */
  Fire(...args: T): void {
    const snapshot = this._records.slice();
    // Detach waiters before callbacks: a reentrant Fire must not steal this emission.
    const waiting = this._waiting;
    this._waiting = [];
    for (const record of snapshot) {
      if (!record.connected) continue;
      if (record.once) this._disconnect(record);
      try {
        record.callback(...args);
      } catch (error) {
        // Roblox reports errors from event handlers without breaking the
        // remaining connections, so mirror that behaviour.
        console.error("[Signal] Error in connected callback:", error);
      }
    }

    for (const thread of waiting) thread.resolve(args);
  }

  /** Disconnects every callback and discards pending wait registrations. */
  DisconnectAll(): void {
    for (const record of this._records) {
      record.connected = false;
    }
    this._records = [];
    this._waiting = [];
  }

  /** Number of currently connected callbacks. */
  get ConnectionCount(): number {
    return this._records.length;
  }

  private _connect(
    callback: SignalCallback<T>,
    once: boolean,
  ): RBXScriptConnection {
    if (typeof callback !== "function") {
      throw new TypeError("Signal callback must be a function");
    }

    const record = {} as ConnectionRecord<T>;
    record.callback = callback;
    record.once = once;
    record.connected = true;
    record.connection = {
      get Connected(): boolean {
        return record.connected;
      },
      Disconnect: (): void => {
        this._disconnect(record);
      },
    };

    this._records.push(record);
    return record.connection;
  }

  private _disconnect(record: ConnectionRecord<T>): void {
    if (!record.connected) return;
    record.connected = false;
    const index = this._records.indexOf(record);
    if (index !== -1) this._records.splice(index, 1);
  }
}

// ---------------------------------------------------------------------------
// Vector3
// ---------------------------------------------------------------------------

export class Vector3 {
  readonly X: number;
  readonly Y: number;
  readonly Z: number;

  constructor(x = 0, y = 0, z = 0) {
    this.X = x;
    this.Y = y;
    this.Z = z;
  }

  static new(x = 0, y = 0, z = 0): Vector3 {
    return new Vector3(x, y, z);
  }

  static get zero(): Vector3 {
    return new Vector3(0, 0, 0);
  }

  static get one(): Vector3 {
    return new Vector3(1, 1, 1);
  }

  static get xAxis(): Vector3 {
    return new Vector3(1, 0, 0);
  }

  static get yAxis(): Vector3 {
    return new Vector3(0, 1, 0);
  }

  static get zAxis(): Vector3 {
    return new Vector3(0, 0, 1);
  }

  get Magnitude(): number {
    return Math.sqrt(this.X * this.X + this.Y * this.Y + this.Z * this.Z);
  }

  get Unit(): Vector3 {
    const magnitude = this.Magnitude;
    if (magnitude === 0) return Vector3.zero;
    return new Vector3(
      this.X / magnitude,
      this.Y / magnitude,
      this.Z / magnitude,
    );
  }

  Lerp(other: Vector3, alpha: number): Vector3 {
    return new Vector3(
      this.X + (other.X - this.X) * alpha,
      this.Y + (other.Y - this.Y) * alpha,
      this.Z + (other.Z - this.Z) * alpha,
    );
  }

  Dot(other: Vector3): number {
    return this.X * other.X + this.Y * other.Y + this.Z * other.Z;
  }

  Cross(other: Vector3): Vector3 {
    return new Vector3(
      this.Y * other.Z - this.Z * other.Y,
      this.Z * other.X - this.X * other.Z,
      this.X * other.Y - this.Y * other.X,
    );
  }

  add(other: Vector3): Vector3 {
    return new Vector3(this.X + other.X, this.Y + other.Y, this.Z + other.Z);
  }

  sub(other: Vector3): Vector3 {
    return new Vector3(this.X - other.X, this.Y - other.Y, this.Z - other.Z);
  }

  mul(other: Vector3 | number): Vector3 {
    if (typeof other === "number") {
      return new Vector3(this.X * other, this.Y * other, this.Z * other);
    }
    return new Vector3(this.X * other.X, this.Y * other.Y, this.Z * other.Z);
  }

  div(other: Vector3 | number): Vector3 {
    if (typeof other === "number") {
      return new Vector3(this.X / other, this.Y / other, this.Z / other);
    }
    return new Vector3(this.X / other.X, this.Y / other.Y, this.Z / other.Z);
  }

  neg(): Vector3 {
    return new Vector3(-this.X, -this.Y, -this.Z);
  }

  Abs(): Vector3 {
    return new Vector3(Math.abs(this.X), Math.abs(this.Y), Math.abs(this.Z));
  }

  Floor(): Vector3 {
    return new Vector3(
      Math.floor(this.X),
      Math.floor(this.Y),
      Math.floor(this.Z),
    );
  }

  Ceil(): Vector3 {
    return new Vector3(Math.ceil(this.X), Math.ceil(this.Y), Math.ceil(this.Z));
  }

  Min(other: Vector3): Vector3 {
    return new Vector3(
      Math.min(this.X, other.X),
      Math.min(this.Y, other.Y),
      Math.min(this.Z, other.Z),
    );
  }

  Max(other: Vector3): Vector3 {
    return new Vector3(
      Math.max(this.X, other.X),
      Math.max(this.Y, other.Y),
      Math.max(this.Z, other.Z),
    );
  }

  FuzzyEquals(other: Vector3, epsilon = 1e-4): boolean {
    return this.sub(other).Magnitude <= epsilon;
  }

  toString(): string {
    return `${this.X}, ${this.Y}, ${this.Z}`;
  }
}

// ---------------------------------------------------------------------------
// CFrame
// ---------------------------------------------------------------------------

export class CFrame {
  private _matrix?:number[];
  readonly Position: Vector3;
  /** Euler angles in radians (X = pitch, Y = yaw, Z = roll). */
  readonly Rotation: Vector3;

  constructor(
    position: Vector3 = Vector3.zero,
    rotation: Vector3 = Vector3.zero,
  ) {
    this.Position = position;
    this.Rotation = rotation;
  }

  /** Exact row-major 3x3 persistence path; Euler angles remain a derived view. */
  static fromComponents(values:readonly number[]):CFrame {
    if(values.length!==12||!values.every(n=>typeof n==='number'&&Number.isFinite(n)))throw new Error('CFrame requires 12 finite components');
    return CFrame._fromBasis(new Vector3(values[0],values[1],values[2]),new Vector3(values[3],values[6],values[9]),new Vector3(values[4],values[7],values[10]),new Vector3(values[5],values[8],values[11]));
  }

  static new(): CFrame;
  static new(x: number, y: number, z: number): CFrame;
  static new(position: Vector3): CFrame;
  static new(position: Vector3, lookAt: Vector3): CFrame;
  static new(
    xOrPosition: number | Vector3 = 0,
    y: number | Vector3 = 0,
    z = 0,
  ): CFrame {
    if (typeof xOrPosition === "number") {
      return new CFrame(
        new Vector3(xOrPosition, typeof y === "number" ? y : 0, z),
      );
    }
    if (y instanceof Vector3) {
      return CFrame.lookAt(xOrPosition, y);
    }
    return new CFrame(xOrPosition);
  }

  /** Rotation-only CFrame from Euler angles (radians), applied as RX * RY * RZ. */
  static Angles(rx = 0, ry = 0, rz = 0): CFrame {
    return new CFrame(Vector3.zero, new Vector3(rx, ry, rz));
  }

  static fromEulerAnglesXYZ(rx = 0, ry = 0, rz = 0): CFrame {
    return CFrame.Angles(rx, ry, rz);
  }

  /** Builds a CFrame at `at` whose LookVector points at `lookAt`. */
  static lookAt(at: Vector3, lookAt: Vector3, up?: Vector3): CFrame {
    const direction = at.sub(lookAt);
    if (direction.Magnitude < 1e-8) {
      return new CFrame(at);
    }

    const zAxis = direction.Unit;
    let upVector = up ?? Vector3.yAxis;
    let xAxis = upVector.Cross(zAxis);

    if (xAxis.Magnitude < 1e-8) {
      // The requested up vector is parallel to the viewing direction.
      upVector = Math.abs(zAxis.Y) < 0.999 ? Vector3.yAxis : Vector3.xAxis;
      xAxis = upVector.Cross(zAxis);
    }

    xAxis = xAxis.Unit;
    const yAxis = zAxis.Cross(xAxis).Unit;
    return CFrame._fromBasis(at, xAxis, yAxis, zAxis);
  }

  get X(): number {
    return this.Position.X;
  }

  get Y(): number {
    return this.Position.Y;
  }

  get Z(): number {
    return this.Position.Z;
  }

  get LookVector(): Vector3 {
    return this._basis().zAxis.mul(-1);
  }

  get RightVector(): Vector3 {
    return this._basis().xAxis;
  }

  get UpVector(): Vector3 {
    return this._basis().yAxis;
  }

  /** Returns a CFrame positioned at this.Position looking at `target`. */
  LookAt(target: Vector3, up?: Vector3): CFrame {
    return CFrame.lookAt(this.Position, target, up);
  }

  Lerp(other: CFrame, alpha: number): CFrame {
    const position = this.Position.Lerp(other.Position, alpha);
    const from = this._basis();
    const to = other._basis();

    const zAxis = from.zAxis.Lerp(to.zAxis, alpha).Unit;
    if (zAxis.Magnitude === 0) {
      return new CFrame(position, this.Rotation.Lerp(other.Rotation, alpha));
    }

    const rawX = from.xAxis.Lerp(to.xAxis, alpha);
    let xAxis = rawX.sub(zAxis.mul(rawX.Dot(zAxis)));
    if (xAxis.Magnitude < 1e-8) {
      xAxis = from.xAxis;
    }
    xAxis = xAxis.Unit;
    const yAxis = zAxis.Cross(xAxis).Unit;

    return CFrame._fromBasis(position, xAxis, yAxis, zAxis);
  }

  Inverse(): CFrame {
    const { xAxis, yAxis, zAxis } = this._basis();
    const p = this.Position;

    // R^-1 = R^T, and the translation of the inverse is -R^T * p.
    const invX = new Vector3(xAxis.X, yAxis.X, zAxis.X);
    const invY = new Vector3(xAxis.Y, yAxis.Y, zAxis.Y);
    const invZ = new Vector3(xAxis.Z, yAxis.Z, zAxis.Z);
    const invPosition = new Vector3(-invX.Dot(p), -invY.Dot(p), -invZ.Dot(p));

    return CFrame._fromBasis(invPosition, invX, invY, invZ);
  }

  mul(other: CFrame): CFrame {
    const otherBasis = other._basis();
    const position = this.PointToWorldSpace(other.Position);
    const xAxis = this.VectorToWorldSpace(otherBasis.xAxis);
    const yAxis = this.VectorToWorldSpace(otherBasis.yAxis);
    const zAxis = this.VectorToWorldSpace(otherBasis.zAxis);
    return CFrame._fromBasis(position, xAxis, yAxis, zAxis);
  }

  PointToWorldSpace(point: Vector3): Vector3 {
    return this.Position.add(this.VectorToWorldSpace(point));
  }

  VectorToWorldSpace(vector: Vector3): Vector3 {
    const { xAxis, yAxis, zAxis } = this._basis();
    return xAxis
      .mul(vector.X)
      .add(yAxis.mul(vector.Y))
      .add(zAxis.mul(vector.Z));
  }

  PointToObjectSpace(point: Vector3): Vector3 {
    return this.Inverse().PointToWorldSpace(point);
  }

  VectorToObjectSpace(vector: Vector3): Vector3 {
    return this.Inverse().VectorToWorldSpace(vector);
  }

  ToEulerAnglesXYZ(): Vector3 {
    return this.Rotation;
  }

  GetComponents(): [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ] {
    const { xAxis, yAxis, zAxis } = this._basis();
    return [
      this.Position.X,
      this.Position.Y,
      this.Position.Z,
      xAxis.X,
      yAxis.X,
      zAxis.X,
      xAxis.Y,
      yAxis.Y,
      zAxis.Y,
      xAxis.Z,
      yAxis.Z,
      zAxis.Z,
    ];
  }

  toString(): string {
    return this.GetComponents().join(", ");
  }

  private _basis(): { xAxis: Vector3; yAxis: Vector3; zAxis: Vector3 } {
    if(this._matrix){const m=this._matrix;return {xAxis:new Vector3(m[0],m[3],m[6]),yAxis:new Vector3(m[1],m[4],m[7]),zAxis:new Vector3(m[2],m[5],m[8])};}
    const rx = this.Rotation.X;
    const ry = this.Rotation.Y;
    const rz = this.Rotation.Z;

    const sx = Math.sin(rx);
    const cx = Math.cos(rx);
    const sy = Math.sin(ry);
    const cy = Math.cos(ry);
    const sz = Math.sin(rz);
    const cz = Math.cos(rz);

    // R = RX(rx) * RY(ry) * RZ(rz). Columns are the local axes.
    const m11 = cy * cz;
    const m12 = -cy * sz;
    const m13 = sy;
    const m21 = sx * sy * cz + cx * sz;
    const m22 = -sx * sy * sz + cx * cz;
    const m23 = -sx * cy;
    const m31 = -cx * sy * cz + sx * sz;
    const m32 = cx * sy * sz + sx * cz;
    const m33 = cx * cy;

    return {
      xAxis: new Vector3(m11, m21, m31),
      yAxis: new Vector3(m12, m22, m32),
      zAxis: new Vector3(m13, m23, m33),
    };
  }

  private static _fromBasis(
    position: Vector3,
    xAxis: Vector3,
    yAxis: Vector3,
    zAxis: Vector3,
  ): CFrame {
    const m11 = xAxis.X;
    const m12 = yAxis.X;
    const m13 = zAxis.X;
    const m22 = yAxis.Y;
    const m23 = zAxis.Y;
    const m32 = yAxis.Z;
    const m33 = zAxis.Z;

    const ry = Math.asin(Math.max(-1, Math.min(1, m13)));
    let rx: number;
    let rz: number;

    if (Math.abs(m13) < 0.999999) {
      rx = Math.atan2(-m23, m33);
      rz = Math.atan2(-m12, m11);
    } else {
      // Gimbal lock: only the combination rx +/- rz is observable.
      rx = Math.atan2(m32, m22);
      rz = 0;
    }

    const result=new CFrame(position,new Vector3(rx,ry,rz));
    result._matrix=[xAxis.X,yAxis.X,zAxis.X,xAxis.Y,yAxis.Y,zAxis.Y,xAxis.Z,yAxis.Z,zAxis.Z];
    return result;
  }
}

// ---------------------------------------------------------------------------
// Color3
// ---------------------------------------------------------------------------

export class Color3 {
  readonly R: number;
  readonly G: number;
  readonly B: number;

  constructor(r = 0, g = 0, b = 0) {
    this.R = r;
    this.G = g;
    this.B = b;
  }

  static new(r = 0, g = 0, b = 0): Color3 {
    return new Color3(r, g, b);
  }

  static fromRGB(r = 0, g = 0, b = 0): Color3 {
    return new Color3(r / 255, g / 255, b / 255);
  }

  static fromHex(hex: string): Color3 {
    let value = hex.trim();
    if (value.startsWith("#")) value = value.slice(1);
    if (value.startsWith("0x") || value.startsWith("0X"))
      value = value.slice(2);

    if (value.length === 3) {
      value = value
        .split("")
        .map((char) => char + char)
        .join("");
    }

    if (!/^[0-9a-fA-F]{6}$/.test(value)) {
      throw new Error(`Invalid hex color: "${hex}"`);
    }

    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    return Color3.fromRGB(r, g, b);
  }

  static get white(): Color3 {
    return new Color3(1, 1, 1);
  }

  static get black(): Color3 {
    return new Color3(0, 0, 0);
  }

  static get red(): Color3 {
    return new Color3(1, 0, 0);
  }

  static get green(): Color3 {
    return new Color3(0, 1, 0);
  }

  static get blue(): Color3 {
    return new Color3(0, 0, 1);
  }

  Lerp(other: Color3, alpha: number): Color3 {
    return new Color3(
      this.R + (other.R - this.R) * alpha,
      this.G + (other.G - this.G) * alpha,
      this.B + (other.B - this.B) * alpha,
    );
  }

  toHex(): string {
    const channel = (value: number): string => {
      const byte = Math.max(0, Math.min(255, Math.round(value * 255)));
      return byte.toString(16).padStart(2, "0");
    };
    return `#${channel(this.R)}${channel(this.G)}${channel(this.B)}`;
  }

  toString(): string {
    return `${this.R}, ${this.G}, ${this.B}`;
  }
}

// ---------------------------------------------------------------------------
// UDim / UDim2
// ---------------------------------------------------------------------------

export class UDim {
  readonly Scale: number;
  readonly Offset: number;

  constructor(scale = 0, offset = 0) {
    this.Scale = scale;
    this.Offset = offset;
  }

  static new(scale = 0, offset = 0): UDim {
    return new UDim(scale, offset);
  }

  Add(other: UDim): UDim {
    return new UDim(this.Scale + other.Scale, this.Offset + other.Offset);
  }

  Sub(other: UDim): UDim {
    return new UDim(this.Scale - other.Scale, this.Offset - other.Offset);
  }

  Lerp(other: UDim, alpha: number): UDim {
    return new UDim(
      this.Scale + (other.Scale - this.Scale) * alpha,
      this.Offset + (other.Offset - this.Offset) * alpha,
    );
  }

  toString(): string {
    return `{${this.Scale}, ${this.Offset}}`;
  }
}

export class UDim2 {
  readonly X: UDim;
  readonly Y: UDim;

  constructor(scaleX = 0, offsetX = 0, scaleY = 0, offsetY = 0) {
    this.X = new UDim(scaleX, offsetX);
    this.Y = new UDim(scaleY, offsetY);
  }

  static new(scaleX = 0, offsetX = 0, scaleY = 0, offsetY = 0): UDim2 {
    return new UDim2(scaleX, offsetX, scaleY, offsetY);
  }

  static fromScale(scaleX = 0, scaleY = 0): UDim2 {
    return new UDim2(scaleX, 0, scaleY, 0);
  }

  static fromOffset(offsetX = 0, offsetY = 0): UDim2 {
    return new UDim2(0, offsetX, 0, offsetY);
  }

  get Width(): UDim {
    return this.X;
  }

  get Height(): UDim {
    return this.Y;
  }

  Add(other: UDim2): UDim2 {
    return new UDim2(
      this.X.Scale + other.X.Scale,
      this.X.Offset + other.X.Offset,
      this.Y.Scale + other.Y.Scale,
      this.Y.Offset + other.Y.Offset,
    );
  }

  Sub(other: UDim2): UDim2 {
    return new UDim2(
      this.X.Scale - other.X.Scale,
      this.X.Offset - other.X.Offset,
      this.Y.Scale - other.Y.Scale,
      this.Y.Offset - other.Y.Offset,
    );
  }

  Lerp(other: UDim2, alpha: number): UDim2 {
    return new UDim2(
      this.X.Scale + (other.X.Scale - this.X.Scale) * alpha,
      this.X.Offset + (other.X.Offset - this.X.Offset) * alpha,
      this.Y.Scale + (other.Y.Scale - this.Y.Scale) * alpha,
      this.Y.Offset + (other.Y.Offset - this.Y.Offset) * alpha,
    );
  }

  toString(): string {
    return `${this.X.toString()}, ${this.Y.toString()}`;
  }
}

// ---------------------------------------------------------------------------
// Enum
// ---------------------------------------------------------------------------

export class EnumItem {
  readonly Name: string;
  readonly Value: number;
  readonly EnumType: EnumType;

  constructor(name: string, value: number, enumType: EnumType) {
    this.Name = name;
    this.Value = value;
    this.EnumType = enumType;
  }

  toString(): string {
    return `Enum.${this.EnumType.Name}.${this.Name}`;
  }
}

export class EnumType {
  readonly Name: string;
  private readonly _items = new Map<string, EnumItem>();

  constructor(name: string, items: Record<string, number>) {
    this.Name = name;
    for (const [itemName, value] of Object.entries(items)) {
      const item = new EnumItem(itemName, value, this);
      this._items.set(itemName, item);
      Object.defineProperty(this, itemName, {
        value: item,
        enumerable: true,
        writable: false,
        configurable: false,
      });
    }
  }

  GetEnumItems(): EnumItem[] {
    return Array.from(this._items.values());
  }

  GetItem(name: string): EnumItem | undefined {
    return this._items.get(name);
  }

  toString(): string {
    return `Enum.${this.Name}`;
  }
}

export type EnumTypeWithItems<T extends string> = EnumType &
  Record<T, EnumItem>;

export type PartTypeEnum = EnumTypeWithItems<"Block" | "Ball" | "Cylinder">;
export type MaterialEnum = EnumTypeWithItems<
  "Plastic" | "Neon" | "SmoothPlastic" | "Grass"
>;

/**
 * Mock of Roblox's global Enum object. Add more enum types here as later
 * phases need them; consumers can already use `Enum.PartType.Block` and
 * `Enum.Material.Neon` with full type safety.
 */
export const Enum: {
  EasingStyle: EnumTypeWithItems<"Linear" | "Sine" | "Back" | "Quad" | "Quart" | "Quint" | "Bounce" | "Elastic" | "Exponential" | "Circular" | "Cubic">;
  EasingDirection: EnumTypeWithItems<"In" | "Out" | "InOut">;
  PlaybackState: EnumTypeWithItems<"Begin" | "Delayed" | "Playing" | "Paused" | "Completed" | "Cancelled">;
  PartType: PartTypeEnum;
  Material: MaterialEnum;
} = {
  EasingStyle: new EnumType("EasingStyle", {Linear:0, Sine:1, Back:2, Quad:3, Quart:4, Quint:5, Bounce:6, Elastic:7, Exponential:8, Circular:9, Cubic:10}) as typeof Enum.EasingStyle,
  EasingDirection: new EnumType("EasingDirection", {In:0,Out:1,InOut:2}) as typeof Enum.EasingDirection,
  PlaybackState: new EnumType("PlaybackState", {Begin:0,Delayed:1,Playing:2,Paused:3,Completed:4,Cancelled:5}) as typeof Enum.PlaybackState,
  PartType: new EnumType("PartType", {
    Block: 1,
    Ball: 0,
    Cylinder: 2,
  }) as PartTypeEnum,
  Material: new EnumType("Material", {
    Plastic: 256,
    SmoothPlastic: 272,
    Neon: 288,
    Grass: 1280,
  }) as MaterialEnum,
};
