/** Descriptive contract, not a hostile-code safety guarantee. */
export const RUNTIME_CAPABILITIES = {
  contractVersion: 2,
  execution: {
    engine: 'wasmoon-lua54',
    defaultPlayTarget:'dedicated-worker',
    scope:'LuaEngine/explicit legacy_play; Worker sessions override resource isolation',
    legacyPlayRequiresExplicitOptIn:true,
    language: 'limited-luau-preprocessor',
    isolation: 'main-thread-cooperative',
    terminableWorker: false,
    safeForUntrustedCode: false,
    nativeRobloxEngine: false,
  },
  isolatedProbe: {
    isolation:'dedicated-worker',
    terminableWorker:true,
    parentDeadline:true,
    safeForUntrustedCode:false,
    authoritativeWorldInWorker:true,
    liveViewport:false,
    multiplayer:false,
    maxInputOutputBytes:2*1024*1024,
    maxNodes:512,
    maxDurationMs:5000,
    maxDeadlineMs:15000,
  },
  interactiveWorker:{isolation:'dedicated-worker',terminableWorker:true,parentWatchdog:true,safeForUntrustedCode:false,liveViewport:true,multiplayer:false,snapshotHz:5,maxInFlightFrames:1,maxPendingCommands:16,maxSessionMs:120000},
  editorTransactions:{target:'emulator-editor',atomicity:'detached-tree-pointer-swap',explicitCommit:true,optimisticConflicts:true,maxOperations:32,maxUndo:4,persistence:'session-memory-only',nativeStudioVerified:false},
  diagnostics:{mode:'snapshot-and-error-trace',sourceHashes:true,breakpoints:false,locals:false,nativeStudioVerified:false},
  scenarios:{contract:'snbx-fixed-step-v2',target:'disposable-dedicated-worker',fixedStepSeconds:1/60,maxTicks:600,seededLuaMath:true,replay:'observation-comparison-not-native-determinism',assertionsRequired:true,nativeStudioVerified:false},
  multiplayer:{transport:'same-origin-broadcast-channel',protocol:2,authenticated:false,propertyReplication:false,remoteAddressing:'unambiguous-structural-path',maxPeers:32,maxMessageBytes:65536,peerRatePerSecond:120,duplicateServerPolicy:'sticky-conflict-until-restart',combinedWorldIsolation:false,nativeStudioVerified:false},
  characterLifecycle:{canonicalEvents:true,stablePlayerOnRespawn:true,rig:'lightweight-R6-like-subset',autoRespawn:true,maxSpawnsPerSession:64,respawnTimeRangeSeconds:[0,60],loadCharacterAsync:'synchronous-emulator-subset-no-avatar-loading',peerCharacterReplication:false},
  scriptRealms:{script:'server',localScript:'client',moduleCache:'per-realm',remoteDirectionChecks:true,hostileCodeBoundary:false},
  verification: {
    staticAnalysis: 'pinned-native-luau-and-roblox-definitions',
    staticPassImpliesGameplayPass: false,
    playStateImpliesScenarioPass: false,
    studioVerified: false,
  },
  limits: {
    scriptDataBytes:4*1024*1024,
    dataValueBytes:64*1024,
    transferBytes:512*1024,
    dataDepth:24,
    dataEntries:4096,
    treeQueryNodes:4096,
    destroyTreeDepth:128,
    cloneTreeDepth:128,
    treeQueryNameBytes:512*1024,
    attributesPerInstance:128,
    scriptInstances:2048,
    workerScriptInstances:384,
    tweens:256,
    tagNames:128,
    tagAssociations:1024,
    tagNameBytes:128,
    tweenGoals:32,
    luaMemoryBytes: 32 * 1024 * 1024,
    queuedTasks: 2048,
    queuedResumesPerPump: 100,
    pendingHostEvents: 2048,
    pendingHostEventBytes:2*1024*1024,
    hostEventValueBytes:64*1024,
    bridgeHandles: 10000,
    signalSubscriptions: 2048,
    sourceBytes: 256 * 1024,
    retainedLogs: 2000,
    logCharacters: 4096,
    instructionsPerResume: 1000000,
  },
  persistence:{projectJsonVersion:1,typedProjectRoundtrip:true,externalReferences:'reject',unknownProperties:'reject',lossyExportRequiresAcknowledgement:true,xmlImport:'implemented-class-property-subset-only',binaryRobloxImport:false,nativeAttributesBinaryEncoding:false,nativeStudioVerified:false,indexedDbPreviousRevision:true,indexedDbOptimisticConflicts:true},
  memoryLimitScope: 'Lua allocator only; excludes JS objects, browser memory and WASM reserved capacity',
  limitations: [
    'Not a security sandbox; trusted projects only',
    'No independent hard wall-clock termination of synchronous main-thread work',
    'Bridge world objects, coroutine machinery and module results remain shared between scripts',
    'No full Roblox engine, networking, physics or API parity',
  ],
} as const;

/** Bound plain wire data before JSON.stringify/structured clone. Not heap accounting. */
export function assertWireBudget(value:unknown,maxBytes:number,maxDepth=160,maxEntries=100000):void {
  let bytes=0,entries=0;
  const path=new Set<object>();
  const check=(ok:boolean)=>{if(!ok)throw new Error('Wire payload resource limit exceeded');};
  const add=(n:number)=>{bytes+=n;check(bytes<=maxBytes);};
  const text=(s:string)=>{
    check(s.length<=maxBytes-bytes);add(2);
    for(let i=0;i<s.length;i++){
      const c=s.charCodeAt(i);
      if(c<32)add(6);
      else if(c===34||c===92)add(2);
      else if(c<128)add(1);
      else if(c<2048)add(2);
      else if(c>=0xd800&&c<=0xdbff&&i+1<s.length&&s.charCodeAt(i+1)>=0xdc00&&s.charCodeAt(i+1)<=0xdfff){add(4);i++;}
      else if(c>=0xd800&&c<=0xdfff)add(6);
      else add(3);
    }
  };
  const walk=(v:unknown,depth:number):void=>{
    check(depth<=maxDepth&&++entries<=maxEntries);
    if(v===null||v===undefined){add(4);return;}
    if(typeof v==='string'){text(v);return;}
    if(typeof v==='number'){check(Number.isFinite(v));add(String(v).length);return;}
    if(typeof v==='boolean'){add(v?4:5);return;}
    check(typeof v==='object');
    const object=v as object;
    check(Array.isArray(object)||Object.getPrototypeOf(object)===Object.prototype||Object.getPrototypeOf(object)===null);
    check(!path.has(object));path.add(object);add(2);
    if(Array.isArray(object)){
      check(Object.getPrototypeOf(object)===Array.prototype&&!Object.prototype.hasOwnProperty.call(object,'toJSON'));
      check(object.length<=maxEntries-entries);
      for(let i=0;i<object.length;i++){
        const d=Object.getOwnPropertyDescriptor(object,String(i));
        check(!d||'value' in d!);if(i)add(1);walk(d?.value,depth+1);
      }
    }else{
      let first=true;
      for(const key in object)if(Object.prototype.hasOwnProperty.call(object,key)){
        const d=Object.getOwnPropertyDescriptor(object,key)!;check('value' in d);
        if(!first)add(1);first=false;text(key);add(1);walk(d.value,depth+1);
      }
    }
    path.delete(object);
  };
  check(Number.isSafeInteger(maxBytes)&&maxBytes>0);walk(value,0);
}
