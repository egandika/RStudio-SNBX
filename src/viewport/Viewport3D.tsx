import {StableResourcePool} from '../performance/stableResourcePool';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { BasePart, DataModel, Part, RBXInstance } from '../runtime/instance';
import type { PlaytestController } from '../runtime/playtest';

export interface Viewport3DProps {
  game:DataModel;
  selected:RBXInstance|null;
  onSelect:(instance:RBXInstance|null)=>void;
  playtest?:PlaytestController;
  playing?:boolean;
  workerInput?:{root?:BasePart;keys:(keys:string[])=>void;jump:()=>void;click:(part:BasePart)=>void};
}
export function Viewport3D(props:Viewport3DProps) {
  const container=useRef<HTMLDivElement>(null);
  const latest=useRef(props); latest.current=props;
  const [error,setError]=useState<string|null>(null);
  useEffect(()=>{
    const host=container.current!;
    let renderer:THREE.WebGLRenderer;
    try {renderer=new THREE.WebGLRenderer({antialias:true});setError(null);}
    catch(e) {setError(`WebGL tidak tersedia: ${String(e)}`);return;}
    renderer.setPixelRatio(Math.min(window.devicePixelRatio,2));
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=THREE.PCFSoftShadowMap;
    host.appendChild(renderer.domElement);
    const scene=new THREE.Scene();scene.background=new THREE.Color('#a8c9e6');
    scene.fog=new THREE.Fog('#a8c9e6',180,900);
    const camera=new THREE.PerspectiveCamera(55,1,0.1,3000);camera.position.set(22,18,25);
    const controls=new OrbitControls(camera,renderer.domElement);controls.target.set(0,2,0);controls.enableDamping=true;controls.maxDistance=600;controls.minDistance=3;controls.maxPolarAngle=Math.PI*0.49;
    scene.add(new THREE.AmbientLight(0xffffff,1.5));
    const sun=new THREE.DirectionalLight(0xfff5e5,2.5);sun.position.set(30,65,25);sun.castShadow=true;sun.shadow.mapSize.set(2048,2048);
    Object.assign(sun.shadow.camera,{left:-80,right:80,top:80,bottom:-80,near:1,far:180});sun.shadow.bias=-0.0002;scene.add(sun);scene.add(sun.target);
    const grid=new THREE.GridHelper(256,128,0x506c88,0x89a3a8);grid.position.y=0.015;scene.add(grid);
    const geometries={Block:new THREE.BoxGeometry(1,1,1),Ball:new THREE.SphereGeometry(0.5,24,16),Cylinder:new THREE.CylinderGeometry(0.5,0.5,1,24)};
    geometries.Cylinder.rotateZ(Math.PI/2);
    const meshes=new StableResourcePool<THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>>(()=>{
      const mesh=new THREE.Mesh(geometries.Block,new THREE.MeshStandardMaterial());scene.add(mesh);return mesh;
    },mesh=>{scene.remove(mesh);mesh.material.dispose();});
    let renderError=false,frames=0;
    const selection=new THREE.BoxHelper(new THREE.Object3D(),0x278bff);selection.visible=false;scene.add(selection);
    const raycaster=new THREE.Raycaster(),pointer=new THREE.Vector2();
    let downX=0,downY=0;
    const down=(e:PointerEvent)=>{downX=e.clientX;downY=e.clientY;host.focus();};
    const up=(e:PointerEvent)=>{
      if(e.button!==0 || Math.hypot(e.clientX-downX,e.clientY-downY)>5)return;
      const rect=renderer.domElement.getBoundingClientRect();pointer.set((e.clientX-rect.left)/rect.width*2-1,-(e.clientY-rect.top)/rect.height*2+1);
      raycaster.setFromCamera(pointer,camera);
      const hit=raycaster.intersectObjects([...meshes.values()].filter(m=>{const p=m.userData.part as BasePart;return p.CanQuery && p.Transparency<1;}))[0];
      const part=hit?.object.userData.part as BasePart|undefined;
      if(latest.current.playing) {if(part){if(latest.current.workerInput)latest.current.workerInput.click(part);else latest.current.playtest?.botClickDetector(part);}}
      else latest.current.onSelect(part ?? null);
    };
    renderer.domElement.addEventListener('pointerdown',down);renderer.domElement.addEventListener('pointerup',up);
    const resize=()=>{const w=host.clientWidth,h=host.clientHeight;if(!w||!h)return;renderer.setSize(w,h);camera.aspect=w/h;camera.updateProjectionMatrix();};
    const observer=new ResizeObserver(resize);observer.observe(host);resize();
    let frame=0,wasPlaying=false;
    const follow=new THREE.Vector3();
    const render=()=>{
      const state=latest.current;
      // A mirror can be retired before React commits its replacement props.
      if(state.game.IsDestroyed()){frame=requestAnimationFrame(render);return;}
      const parts=state.game.Workspace.GetDescendants().filter((p):p is BasePart=>p instanceof BasePart && !p.IsDestroyed());
      try{meshes.reconcile(parts.map(part=>part.Id));if(renderError){renderError=false;setError(null);}}
      catch(error){if(!renderError){renderError=true;setError(String(error));}frame=requestAnimationFrame(render);return;}
      for(const part of parts){
        const shape=part instanceof Part?part.Shape.Name:'Block';
        const geometry=geometries[shape as keyof typeof geometries] ?? geometries.Block;
        const mesh=meshes.get(part.Id)!;mesh.userData.part=part;
        mesh.geometry=geometry;mesh.position.set(part.Position.X,part.Position.Y,part.Position.Z);
        const rotation=part.CFrame.Rotation;mesh.rotation.set(rotation.X,rotation.Y,rotation.Z,'XYZ');
        mesh.scale.set(Math.max(0.001,part.Size.X),Math.max(0.001,part.Size.Y),Math.max(0.001,part.Size.Z));
        const material=mesh.material;material.color.setRGB(part.Color.R,part.Color.G,part.Color.B,THREE.SRGBColorSpace);
        material.opacity=1-part.Transparency;material.transparent=part.Transparency>0;material.depthWrite=part.Transparency<0.95;
        material.emissive.copy(material.color);material.emissiveIntensity=part.Material.Name==='Neon'?0.6:0;
        material.roughness=part.Material.Name==='SmoothPlastic'?0.3:0.8;
        mesh.visible=part.Transparency<1;mesh.castShadow=part.CastShadow;mesh.receiveShadow=true;
      }
      scene.updateMatrixWorld(true);
      const mesh=state.selected instanceof BasePart?meshes.get(state.selected.Id):undefined;
      selection.visible=!!mesh;
      if(mesh){selection.setFromObject(mesh);selection.update();}
      const root=state.playing?(state.workerInput?.root??state.playtest?.character?.root):undefined;
      controls.enablePan=!state.playing;
      if(root && !root.IsDestroyed()){
        follow.set(root.Position.X,root.Position.Y+1,root.Position.Z);
        if(!wasPlaying){camera.position.copy(follow).add(new THREE.Vector3(10,7,14));controls.target.copy(follow);}
        else {const delta=follow.clone().sub(controls.target);camera.position.add(delta);controls.target.copy(follow);}
        sun.position.copy(follow).add(new THREE.Vector3(30,65,25));sun.target.position.copy(follow);
      }
      wasPlaying=!!state.playing;controls.update();renderer.render(scene,camera);
      if(++frames%30===0)host.dataset.renderStats=JSON.stringify({...meshes.snapshot(),frames,geometries:renderer.info.memory.geometries});
      frame=requestAnimationFrame(render);
    };
    render();
    return ()=>{
      cancelAnimationFrame(frame);observer.disconnect();controls.dispose();
      renderer.domElement.removeEventListener('pointerdown',down);renderer.domElement.removeEventListener('pointerup',up);
      meshes.clear();
      for(const geometry of Object.values(geometries))geometry.dispose();
      grid.geometry.dispose();(grid.material as THREE.Material).dispose();selection.geometry.dispose();(selection.material as THREE.Material).dispose();sun.shadow.map?.dispose();
      renderer.dispose();renderer.domElement.remove();
    };
  },[]);
  useEffect(()=>{
    if(!props.workerInput||!container.current)return;
    const host=container.current, keys=new Set<string>();
    const down=(event:KeyboardEvent)=>{
      if(!latest.current.playing||/INPUT|TEXTAREA|SELECT/.test((event.target as HTMLElement)?.tagName)||(event.target as HTMLElement)?.isContentEditable)return;
      if(['KeyW','KeyA','KeyS','KeyD'].includes(event.code)){event.preventDefault();if(!keys.has(event.code)){keys.add(event.code);latest.current.workerInput?.keys([...keys]);}}
      if(event.code==='Space'&&!event.repeat){event.preventDefault();latest.current.workerInput?.jump();}
    };
    const up=(event:KeyboardEvent)=>{if(keys.delete(event.code))latest.current.workerInput?.keys([...keys]);};
    const blur=()=>{keys.clear();latest.current.workerInput?.keys([]);};
    host.addEventListener('keydown',down);window.addEventListener('keyup',up);window.addEventListener('blur',blur);
    return ()=>{host.removeEventListener('keydown',down);window.removeEventListener('keyup',up);window.removeEventListener('blur',blur);};
  },[!!props.workerInput]);
  useEffect(()=>{if(props.playing && props.playtest?.character && container.current)return props.playtest.character.bindKeyboard(container.current);},[props.playing,props.playtest,props.playtest?.character]);
  return <div className="viewport" ref={container} tabIndex={0} aria-label="3D viewport, click to focus keyboard controls">{error && <div className="viewport-error">{error}</div>}</div>;
}
export default Viewport3D;
