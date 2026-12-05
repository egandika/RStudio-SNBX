import { Vector3 } from '../runtime/datatypes';
import { BasePart, Workspace } from '../runtime/instance';

export interface Bounds { min: Vector3; max: Vector3 }
/** Conservative world AABB, including rotation. Spheres/cylinders use the same box approximation. */
export function bounds(part: BasePart): Bounds {
  const half = part.Size.mul(0.5);
  const axes = [part.CFrame.VectorToWorldSpace(new Vector3(half.X,0,0)), part.CFrame.VectorToWorldSpace(new Vector3(0,half.Y,0)), part.CFrame.VectorToWorldSpace(new Vector3(0,0,half.Z))];
  const extent = new Vector3(...(['X','Y','Z'] as const).map(k => axes.reduce((n,v) => n+Math.abs(v[k]),0)) as [number,number,number]);
  return { min: part.Position.sub(extent), max: part.Position.add(extent) };
}
const overlaps = (a: Bounds,b: Bounds, epsilon=0.002) => a.min.X<=b.max.X+epsilon && a.max.X>=b.min.X-epsilon && a.min.Y<=b.max.Y+epsilon && a.max.Y>=b.min.Y-epsilon && a.min.Z<=b.max.Z+epsilon && a.max.Z>=b.min.Z-epsilon;

export class PhysicsWorld {
  private velocities = new Map<BasePart,Vector3>();
  private contacts = new Map<string,[BasePart,BasePart]>();
  private grounded = new Set<BasePart>();
  private colliders = new Map<BasePart,{size:Vector3;offset:Vector3}>();
  setCollider(part:BasePart,size:Vector3,offset=Vector3.zero):void {this.colliders.set(part,{size,offset});}
  private box(part:BasePart):Bounds {
    const custom=this.colliders.get(part);
    if(!custom)return bounds(part);
    const half=custom.size.mul(0.5), center=part.Position.add(custom.offset);
    return {min:center.sub(half),max:center.add(half)};
  }
  constructor(readonly workspace: Workspace) {}
  getVelocity(part: BasePart): Vector3 { return this.velocities.get(part) ?? Vector3.zero; }
  setVelocity(part: BasePart, velocity: Vector3): void { this.velocities.set(part,velocity); }
  isGrounded(part: BasePart): boolean { return this.grounded.has(part); }
  /** Caller supplies a fixed small timestep, normally 1/120 second. */
  step(dt: number): void {
    if (!Number.isFinite(dt) || dt<=0) return;
    const parts=this.workspace.GetDescendants().filter((p):p is BasePart=>p instanceof BasePart && !p.IsDestroyed());
    const alive=new Set(parts);
    for(const p of this.velocities.keys()) if(!alive.has(p)) this.velocities.delete(p);
    for(const p of this.colliders.keys()) if(!alive.has(p)) this.colliders.delete(p);
    this.grounded.clear();
    const simulated = new Set<BasePart>();
    for(const part of parts) {
      if(part.Anchored) { this.velocities.delete(part); continue; }
      let velocity=this.getVelocity(part).add(new Vector3(0,-this.workspace.Gravity*dt,0));
      // Axis separation and swept faces prevent tunnelling through thin floors/walls.
      for(const axis of ['X','Z','Y'] as const) {
        const delta=velocity[axis]*dt;
        if(!delta) continue;
        simulated.add(part);
        const before=this.box(part);
        let movement=delta;
        if(part.CanCollide) for(const other of parts) {
          if(other===part || !other.CanCollide || other.IsDestroyed()) continue;
          const obstacle=this.box(other);
          const others=(['X','Y','Z'] as const).filter(a=>a!==axis);
          if(!others.every(a=>before.max[a]>obstacle.min[a]+1e-6 && before.min[a]<obstacle.max[a]-1e-6)) continue;
          if(delta<0 && before.min[axis]>=obstacle.max[axis]-0.003 && before.min[axis]+movement<=obstacle.max[axis]) movement=Math.max(movement,obstacle.max[axis]-before.min[axis]);
          if(delta>0 && before.max[axis]<=obstacle.min[axis]+0.003 && before.max[axis]+movement>=obstacle.min[axis]) movement=Math.min(movement,obstacle.min[axis]-before.max[axis]);
        }
        const shift=new Vector3(axis==='X'?movement:0,axis==='Y'?movement:0,axis==='Z'?movement:0);
        part.Position=part.Position.add(shift);
        if(movement!==delta) {
          if(axis==='Y' && delta<0) this.grounded.add(part);
          velocity=new Vector3(axis==='X'?0:velocity.X,axis==='Y'?0:velocity.Y,axis==='Z'?0:velocity.Z);
        }
      }
      this.velocities.set(part,velocity);
      if(part.Position.Y<this.workspace.FallenPartsDestroyHeight) part.Destroy();
    }
    const next=new Map<string,[BasePart,BasePart]>();
    const boxes=new Map(parts.filter(p=>!p.IsDestroyed()).map(p=>[p,this.box(p)]));
    for(let i=0;i<parts.length;i++) for(let j=i+1;j<parts.length;j++) {
      const a=parts[i],b=parts[j];
      if(!a.CanTouch || !b.CanTouch || !boxes.has(a) || !boxes.has(b) || !overlaps(boxes.get(a)!,boxes.get(b)!)) continue;
      const key=[a.Id,b.Id].sort().join(':');
      if (!this.contacts.has(key) && ((a.Anchored && b.Anchored) || (!simulated.has(a) && !simulated.has(b)))) continue;
      next.set(key,[a,b]);
      if(!this.contacts.has(key)) { a._setTouching(b,true); if(!b.IsDestroyed() && !a.IsDestroyed()) b._setTouching(a,true); }
    }
    for(const [key,[a,b]] of this.contacts) if(!next.has(key)) { a._setTouching(b,false); b._setTouching(a,false); }
    this.contacts=next;
  }
  dispose(): void {
    for(const [a,b] of this.contacts.values()) { a._setTouching(b,false); b._setTouching(a,false); }
    this.contacts.clear(); this.velocities.clear(); this.grounded.clear(); this.colliders.clear();
  }
}
