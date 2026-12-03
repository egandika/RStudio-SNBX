/**
 * Roblox Instance hierarchy.
 *
 * Implements the object-oriented DOM used by the sandbox: RBXInstance is the
 * base class, concrete classes (Part, Script, RemoteEvent, ...) extend it and
 * register themselves in a factory so `Instance.new("Part")` behaves like the
 * Roblox global `Instance.new`.
 */

import {
  CFrame,
  Color3,
  Enum,
  EnumType,
  Signal,
  Vector3,
} from "./datatypes";
import type { EnumItem } from "./datatypes";

// ---------------------------------------------------------------------------
// Class hierarchy
// ---------------------------------------------------------------------------

/** Maps every supported class to its direct base class. */
const CLASS_INHERITANCE: Record<string, string | null> = {
  Instance: null,
  DataModel: "Instance",
  Workspace: "Instance",
  Players: "Instance",
  Player: "Instance",
  Model: "Instance",
  Folder: "Instance",
  BasePart: "Instance",
  Part: "BasePart",
  SpawnLocation: "BasePart",
  Humanoid: "Instance",
  LuaSourceContainer: "Instance",
  BaseScript: "LuaSourceContainer",
  Script: "BaseScript",
  LocalScript: "Script",
  ModuleScript: "LuaSourceContainer",
  RemoteEvent: "Instance",
  ValueBase: "Instance",
  IntValue: "ValueBase",
  StringValue: "ValueBase",
  BoolValue: "ValueBase",
  ClickDetector: "Instance",
  ReplicatedStorage: "Instance",
  ServerScriptService: "Instance",
  StarterPlayer: "Instance",
  StarterPlayerScripts: "Instance",
  StarterGui: "Instance",
  StarterPack: "Instance",
  Lighting: "Instance",
  SoundService: "Instance",
  Teams: "Instance",
};

export function getClassBase(className: string): string | null | undefined {
  return CLASS_INHERITANCE[className];
}

export function isKnownClass(className: string): boolean {
  return Object.prototype.hasOwnProperty.call(CLASS_INHERITANCE, className);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function generateUUID(): string {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }

  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    const value = char === "x" ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
}

function vectorEquals(a: Vector3, b: Vector3): boolean {
  return a.X === b.X && a.Y === b.Y && a.Z === b.Z;
}

function cframeEquals(a: CFrame, b: CFrame): boolean {
  return vectorEquals(a.Position, b.Position) && vectorEquals(a.Rotation, b.Rotation);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

// ---------------------------------------------------------------------------
// RBXInstance
// ---------------------------------------------------------------------------

export class RBXInstance {
  readonly Id: string;
  readonly ClassName: string;

  private _name: string;
  private _parent: RBXInstance | null = null;
  private _children: RBXInstance[] = [];
  private _archivable = true;
  private _destroyed = false;
  private _parentLocked = false;
  private _propertySignals = new Map<string, Signal<[any]>>();
  private _attributeSignals = new Map<string, Signal<[any]>>();
  private _attributes = new Map<string, unknown>();

  /** Fired when a child is added to this instance. */
  readonly ChildAdded = new Signal<[child: RBXInstance]>();
  /** Fired when a child is removed from this instance. */
  readonly ChildRemoved = new Signal<[child: RBXInstance]>();
  /** Fired when a property changes; receives the property name. */
  readonly Changed = new Signal<[propertyName: string]>();
  /** Fired right before the instance is destroyed. */
  readonly Destroying = new Signal<[]>();
  /** Fired when an attribute changes; receives the attribute name. */
  readonly AttributeChanged = new Signal<[attributeName: string]>();

  constructor(className = "Instance") {
    this.Id = generateUUID();
    this.ClassName = className;
    this._name = className;
  }

  get Name(): string {
    return this._name;
  }

  set Name(value: string) {
    if (this._name === value) return;
    const oldValue = this._name;
    this._name = value;
    this._firePropertyChanged("Name", value, oldValue);
  }

  get Parent(): RBXInstance | null {
    return this._parent;
  }

  set Parent(value: RBXInstance | null) {
    if (value === this._parent) return;

    if (this._parentLocked) {
      console.warn(
        `[Instance] Parent of ${this.GetFullName()} is locked and cannot be changed`,
      );
      return;
    }

    if (value === this) {
      throw new Error("An Instance cannot be parented to itself");
    }

    if (value && value.IsDescendantOf(this)) {
      throw new Error("An Instance cannot be parented to one of its descendants");
    }

    const oldParent = this._parent;

    if (oldParent) {
      const index = oldParent._children.indexOf(this);
      if (index !== -1) oldParent._children.splice(index, 1);
    }

    this._parent = value;
    if (value) value._children.push(this);

    if (oldParent) oldParent.ChildRemoved.Fire(this);
    if (value) value.ChildAdded.Fire(this);

    this._firePropertyChanged("Parent", value, oldParent);
  }

  get Archivable(): boolean {
    return this._archivable;
  }

  set Archivable(value: boolean) {
    if (this._archivable === value) return;
    const oldValue = this._archivable;
    this._archivable = value;
    this._firePropertyChanged("Archivable", value, oldValue);
  }

  /** Returns the direct children of this instance. */
  GetChildren(): RBXInstance[] {
    return this._children.slice();
  }

  /** Returns every descendant (children, grandchildren, ...). */
  GetDescendants(): RBXInstance[] {
    const descendants: RBXInstance[] = [];
    const visit = (node: RBXInstance): void => {
      for (const child of node._children) {
        descendants.push(child);
        visit(child);
      }
    };
    visit(this);
    return descendants;
  }

  FindFirstChild(name: string, recursive = false): RBXInstance | undefined {
    if (!name) return undefined;

    if (name.includes(".")) {
      const segments = name.split(".").filter((segment) => segment.length > 0);
      let current: RBXInstance | undefined = this;
      for (const segment of segments) {
        current = current?.FindFirstChild(segment, false);
        if (!current) return undefined;
      }
      return current;
    }

    for (const child of this._children) {
      if (child.Name === name) return child;
    }

    if (recursive) {
      for (const child of this._children) {
        const found = child.FindFirstChild(name, true);
        if (found) return found;
      }
    }

    return undefined;
  }

  FindFirstChildOfClass(className: string): RBXInstance | undefined {
    return this._children.find((child) => child.ClassName === className);
  }

  FindFirstChildWhichIsA(
    className: string,
    recursive = false,
  ): RBXInstance | undefined {
    for (const child of this._children) {
      if (child.IsA(className)) return child;
    }

    if (recursive) {
      for (const child of this._children) {
        const found = child.FindFirstChildWhichIsA(className, true);
        if (found) return found;
      }
    }

    return undefined;
  }

  FindFirstAncestor(name: string): RBXInstance | undefined {
    let current = this._parent;
    while (current) {
      if (current.Name === name) return current;
      current = current._parent;
    }
    return undefined;
  }

  FindFirstAncestorOfClass(className: string): RBXInstance | undefined {
    let current = this._parent;
    while (current) {
      if (current.ClassName === className) return current;
      current = current._parent;
    }
    return undefined;
  }

  FindFirstAncestorWhichIsA(className: string): RBXInstance | undefined {
    let current = this._parent;
    while (current) {
      if (current.IsA(className)) return current;
      current = current._parent;
    }
    return undefined;
  }

  /**
   * Waits for a child with the given name.
   *
   * @param name Child name or dot-separated path ("Model.Part").
   * @param timeout Timeout in seconds, matching Roblox. Resolves with
   *   `undefined` if the child does not appear in time.
   */
  WaitForChild(name: string, timeout?: number): Promise<RBXInstance | undefined> {
    if (name.includes(".")) {
      const segments = name.split(".").filter((segment) => segment.length > 0);
      const [first, ...rest] = segments;
      const startedAt = Date.now();

      return this.WaitForChild(first, timeout).then((child) => {
        if (!child || rest.length === 0) return child;
        const remaining =
          timeout === undefined
            ? undefined
            : Math.max(0, timeout - (Date.now() - startedAt) / 1000);
        return child.WaitForChild(rest.join("."), remaining);
      });
    }

    const existing = this.FindFirstChild(name);
    if (existing) return Promise.resolve(existing);
    if (this._destroyed) return Promise.resolve(undefined);

    return new Promise<RBXInstance | undefined>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let connection: RBXScriptConnectionLike | undefined;
      let destroyingConnection: RBXScriptConnectionLike | undefined;

      const finish = (result: RBXInstance | undefined): void => {
        if (settled) return;
        settled = true;
        connection?.Disconnect();
        destroyingConnection?.Disconnect();
        if (timer !== undefined) clearTimeout(timer);
        resolve(result);
      };

      connection = this.ChildAdded.Connect((child) => {
        if (child.Name === name) finish(child);
      });
      destroyingConnection = this.Destroying.Connect(() => finish(undefined));

      if (timeout !== undefined && Number.isFinite(timeout)) {
        timer = setTimeout(() => finish(undefined), Math.max(0, timeout * 1000));
      }
    });
  }

  IsDescendantOf(ancestor: RBXInstance): boolean {
    let current = this._parent;
    while (current) {
      if (current === ancestor) return true;
      current = current._parent;
    }
    return false;
  }

  IsAncestorOf(descendant: RBXInstance): boolean {
    return descendant.IsDescendantOf(this);
  }

  /**
   * Returns true when this instance is of the given class or derives from it.
   * `IsA("Instance")` is always true.
   */
  IsA(className: string): boolean {
    if (className === "Instance") return true;

    let current: string | null = this.ClassName;
    while (current) {
      if (current === className) return true;
      current = CLASS_INHERITANCE[current] ?? null;
    }
    return false;
  }

  /**
   * Deep clones the instance and its descendants. Returns null when
   * Archivable is false, exactly like Roblox.
   */
  Clone(): this | null {
    if (!this.Archivable) return null;

    const clone = createInstance(this.ClassName) as this;
    this._copyPropertiesTo(clone);

    for (const child of this._children) {
      const childClone = child.Clone();
      if (childClone) childClone.Parent = clone;
    }

    return clone;
  }

  /**
   * Destroys the instance: fires Destroying, destroys children, removes it
   * from its parent and disconnects every signal owned by the instance.
   */
  Destroy(): void {
    if (this._destroyed) return;
    this._destroyed = true;

    this.Destroying.Fire();

    for (const child of this._children.slice()) {
      child.Destroy();
    }
    this._children = [];

    this.Parent = null;
    this._parentLocked = true;

    this.ChildAdded.DisconnectAll();
    this.ChildRemoved.DisconnectAll();
    this.Changed.DisconnectAll();
    this.Destroying.DisconnectAll();
    this.AttributeChanged.DisconnectAll();
    // Include signals owned by subclasses (Touched, Died, remote events, etc.).
    for (const value of Object.values(this)) {
      if (value instanceof Signal) value.DisconnectAll();
    }

    for (const signal of this._propertySignals.values()) {
      signal.DisconnectAll();
    }
    this._propertySignals.clear();

    for (const signal of this._attributeSignals.values()) {
      signal.DisconnectAll();
    }
    this._attributeSignals.clear();
    this._attributes.clear();
  }

  IsDestroyed(): boolean {
    return this._destroyed;
  }

  /** Returns a Roblox-style full name, e.g. "Workspace.Model.Part". */
  GetFullName(): string {
    const names: string[] = [];
    let current: RBXInstance | null = this;

    while (current) {
      // The DataModel root is not part of Roblox's GetFullName() output.
      if (current.Parent === null && current.ClassName === "DataModel") break;
      names.unshift(current.Name);
      current = current.Parent;
    }

    if (names.length === 0) return this.Name;
    return names.join(".");
  }

  /** Returns the DataModel this instance belongs to, if any. */
  GetDataModel(): DataModel | null {
    let current: RBXInstance | null = this;
    while (current) {
      if (current instanceof DataModel) return current;
      current = current.Parent;
    }
    return null;
  }

  GetPropertyChangedSignal<T = any>(propertyName: string): Signal<[T]> {
    let signal = this._propertySignals.get(propertyName);
    if (!signal) {
      signal = new Signal<[any]>();
      this._propertySignals.set(propertyName, signal);
    }
    return signal as Signal<[T]>;
  }

  GetAttribute(name: string): unknown {
    return this._attributes.get(name);
  }

  SetAttribute(name: string, value: unknown): void {
    const oldValue = this._attributes.get(name);
    if (Object.is(oldValue, value)) return;

    if (value === undefined) {
      this._attributes.delete(name);
    } else {
      this._attributes.set(name, value);
    }

    const signal = this._attributeSignals.get(name);
    if (signal) signal.Fire(value);
    this.AttributeChanged.Fire(name);
  }

  GetAttributes(): Record<string, unknown> {
    return Object.fromEntries(this._attributes);
  }

  GetAttributeChangedSignal<T = any>(name: string): Signal<[T]> {
    let signal = this._attributeSignals.get(name);
    if (!signal) {
      signal = new Signal<[any]>();
      this._attributeSignals.set(name, signal);
    }
    return signal as Signal<[T]>;
  }

  /** Copies serializable properties onto a freshly created clone. */
  protected _copyPropertiesTo(target: this): void {
    target.Name = this.Name;
    target.Archivable = this.Archivable;
    target._attributes = new Map(this._attributes);
  }

  protected _firePropertyChanged(
    propertyName: string,
    newValue: unknown,
    oldValue: unknown,
  ): void {
    if (Object.is(oldValue, newValue)) return;
    this.Changed.Fire(propertyName);
    const signal = this._propertySignals.get(propertyName);
    if (signal) signal.Fire(newValue);
  }
}

interface RBXScriptConnectionLike {
  Disconnect(): void;
}

// ---------------------------------------------------------------------------
// DataModel & services
// ---------------------------------------------------------------------------

export class DataModel extends RBXInstance {
  constructor() {
    super("DataModel");
    this.Name = "game";
  }

  get Workspace(): Workspace {
    return this.GetService<Workspace>("Workspace");
  }

  get Players(): Players {
    return this.GetService<Players>("Players");
  }

  get ReplicatedStorage(): ReplicatedStorage {
    return this.GetService<ReplicatedStorage>("ReplicatedStorage");
  }

  get ServerScriptService(): ServerScriptService {
    return this.GetService<ServerScriptService>("ServerScriptService");
  }

  get StarterPlayer(): StarterPlayer {
    return this.GetService<StarterPlayer>("StarterPlayer");
  }

  get StarterGui(): StarterGui {
    return this.GetService<StarterGui>("StarterGui");
  }

  GetService<T extends RBXInstance = RBXInstance>(className: string): T {
    const existing = this.GetChildren().find(
      (child) => child.ClassName === className || child.IsA(className),
    );
    if (existing) return existing as T;
    return Instance.new<T>(className, this);
  }

  FindService(className: string): RBXInstance | undefined {
    return this.GetChildren().find(
      (child) => child.ClassName === className || child.IsA(className),
    );
  }
}

export class Workspace extends RBXInstance {
  private _gravity = 196.2;
  private _fallenPartsDestroyHeight = -500;

  constructor() {
    super("Workspace");
  }

  get Gravity(): number {
    return this._gravity;
  }

  set Gravity(value: number) {
    const oldValue = this._gravity;
    if (oldValue === value) return;
    this._gravity = value;
    this._firePropertyChanged("Gravity", value, oldValue);
  }

  get FallenPartsDestroyHeight(): number {
    return this._fallenPartsDestroyHeight;
  }

  set FallenPartsDestroyHeight(value: number) {
    const oldValue = this._fallenPartsDestroyHeight;
    if (oldValue === value) return;
    this._fallenPartsDestroyHeight = value;
    this._firePropertyChanged("FallenPartsDestroyHeight", value, oldValue);
  }
}

export class Players extends RBXInstance {
  readonly PlayerAdded = new Signal<[player: Player]>();
  readonly PlayerRemoved = new Signal<[player: Player]>();

  private _localPlayer: Player | null = null;

  constructor() {
    super("Players");

    this.ChildAdded.Connect((child) => {
      if (child.IsA("Player")) this.PlayerAdded.Fire(child as Player);
    });
    this.ChildRemoved.Connect((child) => {
      if (child.IsA("Player")) this.PlayerRemoved.Fire(child as Player);
    });
  }

  get LocalPlayer(): Player | null {
    return this._localPlayer;
  }

  set LocalPlayer(value: Player | null) {
    const oldValue = this._localPlayer;
    if (oldValue === value) return;
    this._localPlayer = value;
    this._firePropertyChanged("LocalPlayer", value, oldValue);
  }

  GetPlayers(): Player[] {
    return this.GetChildren().filter((child): child is Player => child.IsA("Player"));
  }

  GetPlayerFromCharacter(character: RBXInstance): Player | undefined {
    return this.GetPlayers().find(player => player.Character === character);
  }

  CreateLocalPlayer(userId: number): Player {
    if (this._localPlayer) return this._localPlayer;

    const player = new Player();
    player.UserId = userId;
    player.Name = `Player${userId}`;
    this._localPlayer = player;
    player.Parent = this;
    return player;
  }
}

export class Player extends RBXInstance {
  readonly CharacterAdded = new Signal<[character: Model]>();
  readonly CharacterRemoved = new Signal<[character: Model]>();

  private _userId = 0;
  private _character: Model | null = null;

  constructor() {
    super("Player");
    this.Name = "Player";
  }

  get UserId(): number {
    return this._userId;
  }

  set UserId(value: number) {
    const oldValue = this._userId;
    if (oldValue === value) return;
    this._userId = value;
    this._firePropertyChanged("UserId", value, oldValue);
  }

  get Character(): Model | null {
    return this._character;
  }

  set Character(value: Model | null) {
    const oldValue = this._character;
    if (oldValue === value) return;
    this._character = value;
    if (oldValue) this.CharacterRemoved.Fire(oldValue);
    if (value) this.CharacterAdded.Fire(value);
    this._firePropertyChanged("Character", value, oldValue);
  }

  LoadCharacter(): Model {
    const character = new Model();
    character.Name = this.Name;
    this.Character = character;
    return character;
  }
}

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

export interface ModelBoundingBox {
  CFrame: CFrame;
  Size: Vector3;
}

export class Model extends RBXInstance {
  private _primaryPart: BasePart | null = null;

  constructor(className = "Model") {
    super(className);
  }

  get PrimaryPart(): BasePart | null {
    return this._primaryPart;
  }

  set PrimaryPart(value: BasePart | null) {
    const oldValue = this._primaryPart;
    if (oldValue === value) return;
    this._primaryPart = value;
    this._firePropertyChanged("PrimaryPart", value, oldValue);
  }

  GetBoundingBox(): ModelBoundingBox {
    const parts = this.GetDescendants().filter((descendant): descendant is BasePart =>
      descendant.IsA("BasePart"),
    );

    if (this._primaryPart && !parts.includes(this._primaryPart)) {
      parts.push(this._primaryPart);
    }

    if (parts.length === 0) {
      return { CFrame: new CFrame(), Size: Vector3.zero };
    }

    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;

    for (const part of parts) {
      const half = part.Size.mul(0.5);
      for (const sx of [-1, 1]) {
        for (const sy of [-1, 1]) {
          for (const sz of [-1, 1]) {
            const corner = part.CFrame.PointToWorldSpace(
              new Vector3(half.X * sx, half.Y * sy, half.Z * sz),
            );
            minX = Math.min(minX, corner.X);
            minY = Math.min(minY, corner.Y);
            minZ = Math.min(minZ, corner.Z);
            maxX = Math.max(maxX, corner.X);
            maxY = Math.max(maxY, corner.Y);
            maxZ = Math.max(maxZ, corner.Z);
          }
        }
      }
    }

    const min = new Vector3(minX, minY, minZ);
    const max = new Vector3(maxX, maxY, maxZ);

    return {
      CFrame: new CFrame(min.add(max).mul(0.5)),
      Size: max.sub(min),
    };
  }

  GetExtentsSize(): Vector3 {
    return this.GetBoundingBox().Size;
  }
}

export class Folder extends RBXInstance {
  constructor() {
    super("Folder");
  }
}

export class ReplicatedStorage extends RBXInstance {
  constructor() {
    super("ReplicatedStorage");
  }
}

export class ServerScriptService extends RBXInstance {
  constructor() {
    super("ServerScriptService");
  }
}

export class StarterPlayer extends RBXInstance {
  constructor() {
    super("StarterPlayer");
  }

  get StarterPlayerScripts(): StarterPlayerScripts | undefined {
    return this.FindFirstChildOfClass("StarterPlayerScripts") as
      | StarterPlayerScripts
      | undefined;
  }
}

export class StarterPlayerScripts extends RBXInstance {
  constructor() {
    super("StarterPlayerScripts");
  }
}

export class StarterGui extends RBXInstance {
  constructor() {
    super("StarterGui");
  }
}

export class StarterPack extends RBXInstance {
  constructor() {
    super("StarterPack");
  }
}

export class Lighting extends RBXInstance {
  constructor() {
    super("Lighting");
  }
}

export class SoundService extends RBXInstance {
  constructor() {
    super("SoundService");
  }
}

export class Teams extends RBXInstance {
  constructor() {
    super("Teams");
  }
}

// ---------------------------------------------------------------------------
// BasePart
// ---------------------------------------------------------------------------

export abstract class BasePart extends RBXInstance {
  readonly Touched = new Signal<[otherPart: BasePart]>();
  readonly TouchEnded = new Signal<[otherPart: BasePart]>();

  private _cframe = new CFrame();
  private _size = new Vector3(4, 1, 2);
  private _color = Color3.fromRGB(163, 162, 165);
  private _material: EnumItem = Enum.Material.Plastic;
  private _transparency = 0;
  private _reflectance = 0;
  private _anchored = false;
  private _canCollide = true;
  private _canTouch = true;
  private _canQuery = true;
  private _castShadow = true;
  private _touching = new Set<BasePart>();

  constructor(className = "BasePart") {
    super(className);
  }

  get CFrame(): CFrame {
    return this._cframe;
  }

  set CFrame(value: CFrame) {
    const oldValue = this._cframe;
    if (cframeEquals(oldValue, value)) return;
    this._cframe = value;
    this._firePropertyChanged("CFrame", value, oldValue);
  }

  get Position(): Vector3 {
    return this._cframe.Position;
  }

  set Position(value: Vector3) {
    const oldCFrame = this._cframe;
    if (vectorEquals(oldCFrame.Position, value)) return;
    this.CFrame = new CFrame(value, oldCFrame.Rotation);
    this._firePropertyChanged("Position", value, oldCFrame.Position);
  }

  /** Roblox's Rotation property is expressed in degrees; CFrame uses radians. */
  get Rotation(): Vector3 { return this.CFrame.Rotation.mul(180 / Math.PI); }
  set Rotation(value: Vector3) {
    const old = this.Rotation;
    this.CFrame = new CFrame(this.Position, value.mul(Math.PI / 180));
    this._firePropertyChanged("Rotation", value, old);
  }

  get Size(): Vector3 {
    return this._size;
  }

  set Size(value: Vector3) {
    const oldValue = this._size;
    if (vectorEquals(oldValue, value)) return;
    this._size = value;
    this._firePropertyChanged("Size", value, oldValue);
  }

  get Color(): Color3 {
    return this._color;
  }

  set Color(value: Color3) {
    const oldValue = this._color;
    if (
      oldValue.R === value.R &&
      oldValue.G === value.G &&
      oldValue.B === value.B
    ) {
      return;
    }
    this._color = value;
    this._firePropertyChanged("Color", value, oldValue);
  }

  get Material(): EnumItem {
    return this._material;
  }

  set Material(value: EnumItem) {
    if (value.EnumType !== (Enum.Material as EnumType)) {
      throw new Error("Material must be an item of Enum.Material");
    }
    const oldValue = this._material;
    if (oldValue === value) return;
    this._material = value;
    this._firePropertyChanged("Material", value, oldValue);
  }

  get Transparency(): number {
    return this._transparency;
  }

  set Transparency(value: number) {
    const clamped = clamp01(value);
    const oldValue = this._transparency;
    if (oldValue === clamped) return;
    this._transparency = clamped;
    this._firePropertyChanged("Transparency", clamped, oldValue);
  }

  get Reflectance(): number {
    return this._reflectance;
  }

  set Reflectance(value: number) {
    const clamped = clamp01(value);
    const oldValue = this._reflectance;
    if (oldValue === clamped) return;
    this._reflectance = clamped;
    this._firePropertyChanged("Reflectance", clamped, oldValue);
  }

  get Anchored(): boolean {
    return this._anchored;
  }

  set Anchored(value: boolean) {
    const oldValue = this._anchored;
    if (oldValue === value) return;
    this._anchored = value;
    this._firePropertyChanged("Anchored", value, oldValue);
  }

  get CanCollide(): boolean {
    return this._canCollide;
  }

  set CanCollide(value: boolean) {
    const oldValue = this._canCollide;
    if (oldValue === value) return;
    this._canCollide = value;
    this._firePropertyChanged("CanCollide", value, oldValue);
  }

  get CanTouch(): boolean {
    return this._canTouch;
  }

  set CanTouch(value: boolean) {
    const oldValue = this._canTouch;
    if (oldValue === value) return;
    this._canTouch = value;
    if (!value) this._touching.clear();
    this._firePropertyChanged("CanTouch", value, oldValue);
  }

  get CanQuery(): boolean {
    return this._canQuery;
  }

  set CanQuery(value: boolean) {
    const oldValue = this._canQuery;
    if (oldValue === value) return;
    this._canQuery = value;
    this._firePropertyChanged("CanQuery", value, oldValue);
  }

  get CastShadow(): boolean {
    return this._castShadow;
  }

  set CastShadow(value: boolean) {
    const oldValue = this._castShadow;
    if (oldValue === value) return;
    this._castShadow = value;
    this._firePropertyChanged("CastShadow", value, oldValue);
  }

  GetTouchingParts(): BasePart[] {
    if (!this._canTouch) return [];
    return Array.from(this._touching).filter(
      (part) => part.CanTouch && !part.IsDestroyed(),
    );
  }

  /**
   * Updates the touch state for another part and fires Touched/TouchEnded.
   * The physics runtime calls this; scripts should use Touched/TouchEnded.
   * @internal
   */
  _setTouching(other: BasePart, touching: boolean): void {
    const alreadyTouching = this._touching.has(other);

    if (touching) {
      if (alreadyTouching) return;
      this._touching.add(other);
      if (this._canTouch && other.CanTouch) this.Touched.Fire(other);
    } else {
      if (!alreadyTouching) return;
      this._touching.delete(other);
      if (this._canTouch && other.CanTouch) this.TouchEnded.Fire(other);
    }
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.CFrame = this.CFrame;
    target.Size = this.Size;
    target.Color = this.Color;
    target.Material = this.Material;
    target.Transparency = this.Transparency;
    target.Reflectance = this.Reflectance;
    target.Anchored = this.Anchored;
    target.CanCollide = this.CanCollide;
    target.CanTouch = this.CanTouch;
    target.CanQuery = this.CanQuery;
    target.CastShadow = this.CastShadow;
  }
}

export class Part extends BasePart {
  private _shape: EnumItem = Enum.PartType.Block;

  constructor(className = "Part") {
    super(className);
  }

  get Shape(): EnumItem {
    return this._shape;
  }

  set Shape(value: EnumItem) {
    if (value.EnumType !== (Enum.PartType as EnumType)) {
      throw new Error("Shape must be an item of Enum.PartType");
    }
    const oldValue = this._shape;
    if (oldValue === value) return;
    this._shape = value;
    this._firePropertyChanged("Shape", value, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.Shape = this.Shape;
  }
}

export class SpawnLocation extends BasePart {
  private _neutral = true;
  private _duration = 10;
  private _enabled = true;

  constructor() {
    super("SpawnLocation");
  }

  get Neutral(): boolean {
    return this._neutral;
  }

  set Neutral(value: boolean) {
    const oldValue = this._neutral;
    if (oldValue === value) return;
    this._neutral = value;
    this._firePropertyChanged("Neutral", value, oldValue);
  }

  get Duration(): number {
    return this._duration;
  }

  set Duration(value: number) {
    const oldValue = this._duration;
    if (oldValue === value) return;
    this._duration = value;
    this._firePropertyChanged("Duration", value, oldValue);
  }

  get Enabled(): boolean {
    return this._enabled;
  }

  set Enabled(value: boolean) {
    const oldValue = this._enabled;
    if (oldValue === value) return;
    this._enabled = value;
    this._firePropertyChanged("Enabled", value, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.Neutral = this.Neutral;
    target.Duration = this.Duration;
    target.Enabled = this.Enabled;
  }
}

// ---------------------------------------------------------------------------
// Humanoid
// ---------------------------------------------------------------------------

export class Humanoid extends RBXInstance {
  readonly Died = new Signal<[]>();
  readonly HealthChanged = new Signal<[health: number]>();
  readonly MoveToFinished = new Signal<[reached: boolean]>();
  readonly Running = new Signal<[speed: number]>();
  readonly Jumping = new Signal<[active: boolean]>();

  private _health = 100;
  private _maxHealth = 100;
  private _walkSpeed = 16;
  private _jumpPower = 50;
  private _jumpHeight = 7.2;
  private _hipHeight = 0;
  private _autoRotate = true;
  private _moveDirection = Vector3.zero;
  private _moveToPosition: Vector3 | null = null;
  private _moveToPart: BasePart | null = null;

  constructor() {
    super("Humanoid");
  }

  get Health(): number {
    return this._health;
  }

  set Health(value: number) {
    const oldValue = this._health;
    const clamped = Math.max(0, Math.min(value, this._maxHealth));
    if (oldValue === clamped) return;
    this._health = clamped;
    this._firePropertyChanged("Health", clamped, oldValue);
    this.HealthChanged.Fire(clamped);
    if (clamped <= 0 && oldValue > 0) this.Died.Fire();
  }

  get MaxHealth(): number {
    return this._maxHealth;
  }

  set MaxHealth(value: number) {
    const oldValue = this._maxHealth;
    const clamped = Math.max(1, value);
    if (oldValue === clamped) return;
    this._maxHealth = clamped;
    if (this._health > clamped) this.Health = clamped;
    this._firePropertyChanged("MaxHealth", clamped, oldValue);
  }

  get WalkSpeed(): number {
    return this._walkSpeed;
  }

  set WalkSpeed(value: number) {
    const oldValue = this._walkSpeed;
    if (oldValue === value) return;
    this._walkSpeed = value;
    this._firePropertyChanged("WalkSpeed", value, oldValue);
  }

  get JumpPower(): number {
    return this._jumpPower;
  }

  set JumpPower(value: number) {
    const oldValue = this._jumpPower;
    if (oldValue === value) return;
    this._jumpPower = value;
    this._firePropertyChanged("JumpPower", value, oldValue);
  }

  get JumpHeight(): number {
    return this._jumpHeight;
  }

  set JumpHeight(value: number) {
    const oldValue = this._jumpHeight;
    if (oldValue === value) return;
    this._jumpHeight = value;
    this._firePropertyChanged("JumpHeight", value, oldValue);
  }

  get HipHeight(): number {
    return this._hipHeight;
  }

  set HipHeight(value: number) {
    const oldValue = this._hipHeight;
    if (oldValue === value) return;
    this._hipHeight = value;
    this._firePropertyChanged("HipHeight", value, oldValue);
  }

  get AutoRotate(): boolean {
    return this._autoRotate;
  }

  set AutoRotate(value: boolean) {
    const oldValue = this._autoRotate;
    if (oldValue === value) return;
    this._autoRotate = value;
    this._firePropertyChanged("AutoRotate", value, oldValue);
  }

  get MoveDirection(): Vector3 {
    return this._moveDirection;
  }

  set MoveDirection(value: Vector3) {
    const oldValue = this._moveDirection;
    if (vectorEquals(oldValue, value)) return;
    this._moveDirection = value;
    this._firePropertyChanged("MoveDirection", value, oldValue);
  }

  get MoveToPosition(): Vector3 | null {
    return this._moveToPosition;
  }

  get MoveToPart(): BasePart | null {
    return this._moveToPart;
  }

  Move(direction: Vector3, _relativeToCamera = false): void {
    this.MoveDirection = direction.Magnitude > 1 ? direction.Unit : direction;
  }

  MoveTo(location: Vector3, part: BasePart | null = null): void {
    this._moveToPosition = location;
    this._moveToPart = part;
  }

  TakeDamage(amount: number): void {
    if (amount <= 0 || this._health <= 0) return;
    this.Health = this._health - amount;
  }

  /** @internal Called by the runtime when a MoveTo target is resolved. */
  _finishMoveTo(reached: boolean): void {
    this._moveToPosition = null;
    this._moveToPart = null;
    this.MoveToFinished.Fire(reached);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.MaxHealth = this.MaxHealth;
    target.Health = this.Health;
    target.WalkSpeed = this.WalkSpeed;
    target.JumpPower = this.JumpPower;
    target.JumpHeight = this.JumpHeight;
    target.HipHeight = this.HipHeight;
    target.AutoRotate = this.AutoRotate;
  }
}

// ---------------------------------------------------------------------------
// Scripts
// ---------------------------------------------------------------------------

export abstract class LuaSourceContainer extends RBXInstance {
  private _source = "";

  constructor(className = "LuaSourceContainer") {
    super(className);
  }

  get Source(): string {
    return this._source;
  }

  set Source(value: string) {
    const oldValue = this._source;
    if (oldValue === value) return;
    this._source = value;
    this._firePropertyChanged("Source", value, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.Source = this.Source;
  }
}

export abstract class BaseScript extends LuaSourceContainer {
  private _enabled = true;

  constructor(className = "BaseScript") {
    super(className);
  }

  get Enabled(): boolean {
    return this._enabled;
  }

  set Enabled(value: boolean) {
    const oldValue = this._enabled;
    if (oldValue === value) return;
    this._enabled = value;
    this._firePropertyChanged("Enabled", value, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.Enabled = this.Enabled;
  }
}

export class Script extends BaseScript {
  constructor(className = "Script") {
    super(className);
  }
}

export class LocalScript extends Script {
  constructor() {
    super("LocalScript");
  }
}

export class ModuleScript extends LuaSourceContainer {
  constructor() {
    super("ModuleScript");
  }
}

// ---------------------------------------------------------------------------
// RemoteEvent
// ---------------------------------------------------------------------------

export interface RemoteEventTransport {
  fireServer(remote: RemoteEvent, args: unknown[]): void;
  fireClient(remote: RemoteEvent, player: Player, args: unknown[]): void;
  fireAllClients(remote: RemoteEvent, args: unknown[]): void;
}
const remoteTransports = new WeakMap<DataModel, RemoteEventTransport>();
export function attachRemoteTransport(game: DataModel, transport?: RemoteEventTransport): void {
  if (transport) remoteTransports.set(game, transport); else remoteTransports.delete(game);
}
export class RemoteEvent extends RBXInstance {
  readonly OnServerEvent = new Signal<[player: Player | null, ...args: any[]]>();
  readonly OnClientEvent = new Signal<[...args: any[]]>();

  constructor(className = "RemoteEvent") {
    super(className);
  }

  /**
   * Local single-process implementation: the call is delivered to the server
   * side of this same sandbox (OnServerEvent). In a networked runtime this
   * would travel over the wire.
   */
  FireServer(...args: any[]): void {
    const transport = this.GetDataModel() && remoteTransports.get(this.GetDataModel()!);
    if (transport) { transport.fireServer(this, args); return; }
    const player = this._getPlayers()?.LocalPlayer ?? null;
    this.OnServerEvent.Fire(player, ...args);
  }

  /** Delivers to the local client when it matches LocalPlayer. */
  FireClient(player: Player, ...args: any[]): void {
    const transport = this.GetDataModel() && remoteTransports.get(this.GetDataModel()!);
    if (transport) { transport.fireClient(this, player, args); return; }
    const localPlayer = this._getPlayers()?.LocalPlayer ?? null;
    if (localPlayer && player !== localPlayer) return;
    this.OnClientEvent.Fire(...args);
  }

  FireAllClients(...args: any[]): void {
    const transport = this.GetDataModel() && remoteTransports.get(this.GetDataModel()!);
    if (transport) { transport.fireAllClients(this, args); return; }
    this.OnClientEvent.Fire(...args);
  }

  private _getPlayers(): Players | null {
    const dataModel = this.GetDataModel();
    return dataModel ? dataModel.GetService<Players>("Players") : null;
  }
}

// ---------------------------------------------------------------------------
// Value objects
// ---------------------------------------------------------------------------

export abstract class ValueBase extends RBXInstance {
  constructor(className = "ValueBase") {
    super(className);
  }
}

export class IntValue extends ValueBase {
  private _value = 0;

  constructor() {
    super("IntValue");
  }

  get Value(): number {
    return this._value;
  }

  set Value(value: number) {
    if (!Number.isFinite(value)) return;
    const integer = Math.trunc(value);
    const oldValue = this._value;
    if (oldValue === integer) return;
    this._value = integer;
    this._firePropertyChanged("Value", integer, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.Value = this.Value;
  }
}

export class StringValue extends ValueBase {
  private _value = "";

  constructor() {
    super("StringValue");
  }

  get Value(): string {
    return this._value;
  }

  set Value(value: string) {
    const oldValue = this._value;
    if (oldValue === value) return;
    this._value = value;
    this._firePropertyChanged("Value", value, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.Value = this.Value;
  }
}

export class BoolValue extends ValueBase {
  private _value = false;

  constructor() {
    super("BoolValue");
  }

  get Value(): boolean {
    return this._value;
  }

  set Value(value: boolean) {
    const oldValue = this._value;
    if (oldValue === value) return;
    this._value = value;
    this._firePropertyChanged("Value", value, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.Value = this.Value;
  }
}

// ---------------------------------------------------------------------------
// ClickDetector
// ---------------------------------------------------------------------------

export class ClickDetector extends RBXInstance {
  readonly MouseClick = new Signal<[player: Player]>();
  readonly RightMouseClick = new Signal<[player: Player]>();
  readonly MouseHoverEnter = new Signal<[player: Player]>();
  readonly MouseHoverLeave = new Signal<[player: Player]>();

  private _maxActivationDistance = 50;

  constructor() {
    super("ClickDetector");
  }

  get MaxActivationDistance(): number {
    return this._maxActivationDistance;
  }

  set MaxActivationDistance(value: number) {
    const oldValue = this._maxActivationDistance;
    if (oldValue === value) return;
    this._maxActivationDistance = value;
    this._firePropertyChanged("MaxActivationDistance", value, oldValue);
  }

  protected override _copyPropertiesTo(target: this): void {
    super._copyPropertiesTo(target);
    target.MaxActivationDistance = this.MaxActivationDistance;
  }
}

// ---------------------------------------------------------------------------
// Factory: Instance.new
// ---------------------------------------------------------------------------

type InstanceConstructor = new () => RBXInstance;

const CLASS_REGISTRY = new Map<string, InstanceConstructor>();

export function registerInstanceClass(
  className: string,
  constructor: InstanceConstructor,
): void {
  CLASS_REGISTRY.set(className, constructor);
}

export function isCreatableClass(className: string): boolean {
  return CLASS_REGISTRY.has(className);
}

export function createInstance(className: string): RBXInstance {
  const constructor = CLASS_REGISTRY.get(className);
  if (!constructor) {
    throw new Error(`Unable to create an Instance of type "${className}"`);
  }
  return new constructor();
}

/**
 * Roblox-compatible `Instance.new(className, parent)`.
 *
 * ```ts
 * const part = Instance.new("Part", game.Workspace);
 * ```
 */
export const Instance = {
  new<T extends RBXInstance = RBXInstance>(
    className: string,
    parent?: RBXInstance | null,
  ): T {
    const instance = createInstance(className) as T;
    if (parent) instance.Parent = parent;
    return instance;
  },
};

function registerBuiltInClasses(): void {
  registerInstanceClass("DataModel", DataModel);
  registerInstanceClass("Workspace", Workspace);
  registerInstanceClass("Players", Players);
  registerInstanceClass("Player", Player);
  registerInstanceClass("Model", Model);
  registerInstanceClass("Folder", Folder);
  registerInstanceClass("Part", Part);
  registerInstanceClass("SpawnLocation", SpawnLocation);
  registerInstanceClass("Humanoid", Humanoid);
  registerInstanceClass("Script", Script);
  registerInstanceClass("LocalScript", LocalScript);
  registerInstanceClass("ModuleScript", ModuleScript);
  registerInstanceClass("RemoteEvent", RemoteEvent);
  registerInstanceClass("IntValue", IntValue);
  registerInstanceClass("StringValue", StringValue);
  registerInstanceClass("BoolValue", BoolValue);
  registerInstanceClass("ClickDetector", ClickDetector);
  registerInstanceClass("ReplicatedStorage", ReplicatedStorage);
  registerInstanceClass("ServerScriptService", ServerScriptService);
  registerInstanceClass("StarterPlayer", StarterPlayer);
  registerInstanceClass("StarterPlayerScripts", StarterPlayerScripts);
  registerInstanceClass("StarterGui", StarterGui);
  registerInstanceClass("StarterPack", StarterPack);
  registerInstanceClass("Lighting", Lighting);
  registerInstanceClass("SoundService", SoundService);
  registerInstanceClass("Teams", Teams);
}

registerBuiltInClasses();