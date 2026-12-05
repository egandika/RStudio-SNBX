import { CFrame, Color3, Vector3 } from "./datatypes";
import {
  BasePart,
  ClickDetector,
  DataModel,
  Humanoid,
  Instance,
  Model,
  Part,
  Player,
} from "./instance";
import { PhysicsWorld } from "../viewport/physics";

export class CharacterController {
  readonly player: Player;
  readonly model: Model;
  readonly root: Part;
  readonly humanoid: Humanoid;
  private keys = new Set<string>();
  private body: { part: Part; offset: Vector3 }[] = [];
  private unbind?: () => void;
  private deathConnection;
  constructor(
    readonly game: DataModel,
    readonly physics: PhysicsWorld,
    player?: Player,
  ) {
    this.player = player ?? Instance.new<Player>("Player");
    if (!player) {
      this.player.Name = "Player1";
      this.player.UserId = 1;
    }
    this.model = Instance.new<Model>("Model", game.Workspace);
    this.model.Name = this.player.Name;
    this.humanoid = Instance.new<Humanoid>("Humanoid", this.model);
    this.root = Instance.new<Part>("Part", this.model);
    this.root.Name = "HumanoidRootPart";
    this.root.Size = new Vector3(2, 2, 1);
    this.root.Transparency = 1;
    physics.setCollider(
      this.root,
      new Vector3(2, 5.4, 1),
      new Vector3(0, -0.3, 0),
    );
    const spawn = game.Workspace.GetDescendants().find((p) =>
      p.IsA("SpawnLocation"),
    ) as BasePart | undefined;
    this.root.Position = (spawn?.Position ?? Vector3.zero).add(
      new Vector3(0, (spawn?.Size.Y ?? 0) / 2 + 3.1, 0),
    );
    this.model.PrimaryPart = this.root;
    const limb = (
      name: string,
      size: Vector3,
      offset: Vector3,
      color: Color3,
    ) => {
      const part = Instance.new<Part>("Part", this.model);
      part.Name = name;
      part.Size = size;
      part.Color = color;
      part.Anchored = true;
      part.CanCollide = false;
      part.CanTouch = false;
      this.body.push({ part, offset });
    };
    limb(
      "Torso",
      new Vector3(2, 2, 1),
      Vector3.zero,
      Color3.fromRGB(43, 113, 202),
    );
    limb(
      "Head",
      new Vector3(1.4, 1.4, 1.4),
      new Vector3(0, 1.7, 0),
      Color3.fromRGB(245, 205, 48),
    );
    for (const side of [-1, 1]) {
      limb(
        side < 0 ? "Left Arm" : "Right Arm",
        new Vector3(1, 2, 1),
        new Vector3(side * 1.5, 0, 0),
        Color3.fromRGB(245, 205, 48),
      );
      limb(
        side < 0 ? "Left Leg" : "Right Leg",
        new Vector3(1, 2, 1),
        new Vector3(side * 0.5, -2, 0),
        Color3.fromRGB(80, 99, 124),
      );
    }
    // The root is the sole collider; its physical center remains the canonical root position.
    this.syncBody();
    this.deathConnection = this.humanoid.Died.Connect(() => {
      if (this.humanoid.MoveToPosition) this.humanoid._finishMoveTo(false);
      this.keys.clear();
    });
  }
  publish(beforeCharacter?: () => void): void {
    this.game.Players.LocalPlayer = this.player;
    this.player.Parent = this.game.Players; // Players automatically emits PlayerAdded exactly once.
    beforeCharacter?.();
    this.player.Character = this.model;
  }
  bindKeyboard(element: HTMLElement): () => void {
    this.unbind?.();
    const editable = (event: KeyboardEvent) =>
      /INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement)?.tagName) ||
      (event.target as HTMLElement)?.isContentEditable;
    const down = (event: KeyboardEvent) => {
      if (
        editable(event) ||
        !["KeyW", "KeyA", "KeyS", "KeyD", "Space"].includes(event.code)
      )
        return;
      event.preventDefault();
      if (this.humanoid.MoveToPosition) this.humanoid._finishMoveTo(false);
      this.keys.add(event.code);
      if (event.code === "Space" && !event.repeat) this.botJump();
    };
    const up = (event: KeyboardEvent) => {
      this.keys.delete(event.code);
    };
    const blur = () => {
      this.keys.clear();
      this.humanoid.MoveDirection = Vector3.zero;
    };
    element.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    this.unbind = () => {
      element.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      this.keys.clear();
    };
    return this.unbind;
  }
  setInput(keys: readonly string[]): void {
    if (
      keys.length > 4 ||
      keys.some((key) => !["KeyW", "KeyA", "KeyS", "KeyD"].includes(key))
    )
      throw new Error("Invalid character input");
    this.keys = new Set(keys);
    if (keys.length && this.humanoid.MoveToPosition)
      this.humanoid._finishMoveTo(false);
    if (!keys.length) this.humanoid.MoveDirection = Vector3.zero;
  }
  botMoveTo(target: Vector3): void {
    this.keys.clear();
    this.humanoid.MoveTo(target);
  }
  botJump(): boolean {
    if (this.humanoid.Health <= 0 || !this.physics.isGrounded(this.root))
      return false;
    const v = this.physics.getVelocity(this.root);
    this.physics.setVelocity(
      this.root,
      new Vector3(v.X, this.humanoid.JumpPower, v.Z),
    );
    this.humanoid.Jumping.Fire(true);
    return true;
  }
  botClickDetector(part: BasePart): boolean {
    if (
      this.humanoid.Health <= 0 ||
      part.IsDestroyed() ||
      !part.IsDescendantOf(this.game.Workspace)
    )
      return false;
    const detector = part.FindFirstChildOfClass("ClickDetector") as
      ClickDetector | undefined;
    if (
      !detector ||
      part.Position.sub(this.root.Position).Magnitude >
        detector.MaxActivationDistance
    )
      return false;
    detector.MouseClick.Fire(this.player);
    return true;
  }
  beforeStep(dt: number): void {
    if (this.root.IsDestroyed() || this.model.IsDestroyed()) {
      if (this.model.PrimaryPart === this.root) this.model.PrimaryPart = null;
      if (this.model.IsDestroyed() && this.player.Character === this.model)
        this.player.Character = null;
      this.humanoid.Health = 0;
      return;
    }
    let direction = Vector3.zero;
    const target = this.humanoid.MoveToPosition;
    if (this.humanoid.Health > 0) {
      if (target) {
        const delta = new Vector3(
          target.X - this.root.Position.X,
          0,
          target.Z - this.root.Position.Z,
        );
        if (delta.Magnitude <= Math.max(0.15, this.humanoid.WalkSpeed * dt)) {
          this.humanoid._finishMoveTo(true);
        } else direction = delta.Unit;
      } else if (this.keys.size)
        direction = new Vector3(
          Number(this.keys.has("KeyD")) - Number(this.keys.has("KeyA")),
          0,
          Number(this.keys.has("KeyS")) - Number(this.keys.has("KeyW")),
        ).Unit;
      else direction = this.humanoid.MoveDirection;
    }
    const velocity = this.physics.getVelocity(this.root),
      speed = this.humanoid.WalkSpeed;
    this.physics.setVelocity(
      this.root,
      new Vector3(direction.X * speed, velocity.Y, direction.Z * speed),
    );
    if (direction.Magnitude > 0 && this.humanoid.AutoRotate)
      this.root.CFrame = new CFrame(
        this.root.Position,
        new Vector3(0, Math.atan2(-direction.X, -direction.Z), 0),
      );
  }
  syncBody(): void {
    for (const { part, offset } of this.body)
      if (!part.IsDestroyed())
        part.CFrame = this.root.CFrame.mul(new CFrame(offset));
  }
  dispose(preservePlayer = false): void {
    this.unbind?.();
    this.deathConnection.Disconnect();
    if (this.player.Character === this.model) this.player.Character = null;
    this.model.Destroy();
    if (!preservePlayer) {
      if (this.game.Players.LocalPlayer === this.player)
        this.game.Players.LocalPlayer = null;
      this.player.Destroy();
    }
  }
}
let active: CharacterController | undefined;
export function setActiveCharacter(controller?: CharacterController): void {
  active = controller;
}
export function botMoveTo(targetPos: Vector3): void {
  if (!active) throw new Error("Playtest is not running");
  active.botMoveTo(targetPos);
}
export function botJump(): boolean {
  return active?.botJump() ?? false;
}
export function botClickDetector(part: BasePart): boolean {
  return active?.botClickDetector(part) ?? false;
}
