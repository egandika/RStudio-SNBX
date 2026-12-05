# Stage 7 — multiplayer protocol, script realms and character lifecycle

Date: 2026-12-02.

**Implementation and repeated automated audit complete for the supported emulator subset below.** Actual Roblox Studio/native multiplayer acceptance remains **NOT VERIFIED** on this Linux host. The same-origin transport is **not authenticated**, does **not replicate properties/characters**, and is **not a hostile-code security boundary**. This stage does not implement a production Roblox server. Stage 8 has not been started. No commit, push or merge was performed.

## Research

Reviewed official Creator documentation at revision `14fd62529dd4ede439a75978804e9f0704465c2a`:

- [Remote events](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/scripting/events/remote.md): client → server uses FireServer, with the actual sending Player supplied to OnServerEvent; server → client uses FireClient/FireAllClients. These are one-way notifications, not acknowledged RPCs.
- [Securing the client/server boundary](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/scripting/security/client-server-boundary.md): server game logic must validate context/permission, type/shape, values and request rate. Generic transport bounds cannot decide whether a player owns an item, is close enough, or deserves a reward.
- [Player lifecycle](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/reference/engine/classes/Player.yaml): CharacterAdded/CharacterRemoving, and character reload replacing the old character. Native LoadCharacterAsync also has avatar/UI/backpack behaviors not implemented here.
- [Players](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/reference/engine/classes/Players.yaml): CharacterAutoLoads defaults true, RespawnTime defaults five seconds, and PlayerRemoving precedes removal from Players.
- [Script.Source](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/reference/engine/classes/Script.yaml): ordinary Script/LocalScript source access is protected; editor inspection is a different capability.

## Delivered behavior

### 1. Logical Script / LocalScript realms

- Script launch uses Server context; LocalScript launch uses Client context. Default command execution retains the engine's configured realm.
- RunService:IsServer/IsClient reflects the active scheduled coroutine rather than one engine-wide mode for every script.
- Signal registration captures realm; queued callbacks, task.spawn/defer/delay and resumed tasks preserve it. Dispatch does not inherit the sending coroutine's authority.
- Scenario/replay observation contract is now `snbx-fixed-step-v2` because realm and respawn semantics changed. Scenario grammar stays version 1. Older v1 replay artifacts are refused rather than silently reinterpreted; regenerate a baseline after reviewing the runtime changes.
- ModuleScript require caches/loading guards are separate per realm. A combined emulator world's Server module result is not reused as its Client module result.
- FireServer is allowed from Client Lua only; FireClient/FireAllClients from Server Lua only. Wrong-side OnServerEvent/OnClientEvent access is refused. The actual host/handshake-bound Player is prepended, not a Player claimed inside the payload.
- Server Lua sees Players.LocalPlayer as nil. Client Lua cannot traverse ServerScriptService, including indirect child enumeration and filtered server-private Instance arguments.
- Ordinary Lua cannot read/write Source or assign UserId, Character, or LocalPlayer. Character loading and Players respawn configuration are Server operations. Privileged editor/agent tools still read and edit source intentionally.
- The **Server + Local Client** role supports its local Client coroutine's FireServer loopback, while still rejecting FireServer from its Server Script. Loopback argument tables are copied and bounded; server-private arguments delivered to the local Client become nil.

**Not isolation:** combined Server/Client coroutines still share one emulator world and Lua state. Client-side local writes are not a real replicated client view. The browser/host already possesses the project's serialized source; logical hiding is not protection against developer tools, a privileged agent token, or malicious same-origin JavaScript. Real client/server process separation, secret protection and authoritative replication remain absent.

### 2. Bounded same-origin multiplayer protocol

The BroadcastChannel protocol is now version 2 on `rstudio-sbox-arena-v2`. Older protocol messages are not accepted.

- Validated, copied session identity and room configuration; bounded room/name/ID lengths and safe integer UserIds. Malformed/null sessionStorage data falls back to an in-memory valid identity. The room UI enforces the supported 64-character bound.
- Each Play session has a fresh epoch. Targeted remote messages require a known handshake, stable identity/epoch and increasing sequence. Unknown data traffic cannot create a Player. Retired epochs are rejected within a bounded 64-entry tombstone window.
- Server associates each admitted Client with a host-created Player; OnServerEvent receives that object first. Sender/identity fields inside the application arguments cannot replace it. These are synthetic handshake identities, not authenticated Roblox accounts.
- One discovered Server per room. A second Server causes sticky conflict and stops remote delivery until sessions are restarted with exactly one Server. Losing the selected Server also requires restart; there is no automatic authority migration or rollback of already-delivered messages.
- Client startup waits up to five seconds for the Server handshake before launching LocalScripts. Missing Server fails explicitly; stopping startup cancels the waiter. Ordinary immediate startup FireServer therefore does not require game-authored polling in the tested flow.
- Maximum 32 remote peers, 64 KiB encoded message, 64 application arguments, bounded depth/entries, 32 path segments and 120 messages per second per known wire sender/outbound channel. Reject reporting is throttled; controller log retention is bounded. Local loopback also has payload bounds; Lua task/event/memory budgets remain separate controls.
- Remote addressing and supported Instance arguments use **unambiguous structural paths** in Workspace/ReplicatedStorage. Duplicate sibling matches are refused instead of selecting the wrong object. ServerScriptService/Players references are not supported over this wire subset; unresolved supported references decode as nil. This is not Roblox's replicated Instance-ID protocol.
- Room separation, direction and unicast targets are checked. Client peers cannot send an accepted server broadcast merely by changing the message kind. FireClient targets only a Player belonging to the session; FireAllClients reaches admitted clients and the host's local Client loopback.
- Two-second heartbeat, 15-second stale-peer threshold and bye handling clean up peers/Players. Timers are best effort, including in background tabs. Timeout/removal and server conflict are observable through diagnostics.
- `sbox_get_tree`, `sbox_read_console` and legacy debug snapshots expose multiplayer diagnostics with `authenticated:false` and `propertyReplication:false`.

**Threat boundary:** BroadcastChannel delivers structured-cloned data before application validation, so these limits do not prevent a malicious same-origin sender from allocating browser memory or consuming CPU before rejection. Same-origin JavaScript can observe/forge identities, epochs, sequence numbers or server claims and cause denial of service. There are no cryptographic credentials, trustworthy peer authentication, authoritative movement/ownership checks, encryption or game-specific reward/permission validation. Node/browser tests of protocol rejection are not a penetration-test/security certification. Validate every request in the actual Roblox server's game logic.

### 3. Full lightweight rig respawn lifecycle

- CharacterAutoLoads and RespawnTime exist on Players, including JSON and supported XML import/export. Defaults are true/five seconds; the supported RespawnTime range is 0–60 seconds.
- Initial player publication happens before automatic character publication. With CharacterAutoLoads=false, a Player joins without a character. A PlayerAdded handler can explicitly load one.
- Local controlled Player identity and leaderstats survive death/respawn. Character reload disposes the previous rig/input binding, creates a complete existing R6-like lightweight rig, publishes the new Character and rebinds controls. PlayerAdded is not emitted again for respawn.
- Death/removed root advances a simulation-time respawn timer. Automatic reload occurs only when CharacterAutoLoads is true. Explicit LoadCharacter / LoadCharacterAsync on the supported active local Player creates the full rig rather than an empty Model.
- Canonical CharacterRemoving and PlayerRemoving signals are available; previous non-native CharacterRemoved/PlayerRemoved names remain compatibility aliases. Host-side removal notification ordering is covered by regressions. Owned character Model destruction clears the Character reference; removed roots clear PrimaryPart, preventing invalid serialized references while waiting to respawn.
- Reentrant Character assignment is refused; reentrant Player-removal notification cannot repeatedly emit itself. Destroying a Player disposes its owned character. Stop removes loader hooks, terminates timers through engine disposal and cannot respawn into the editor.
- At most 64 rig spawns per Play session, including initial spawn. A rapid automatic respawn loop reaches a reported resource error once rather than allocating rigs indefinitely or emitting an error every physics substep.
- Worker mirror frames support a null character root. No initial character or a removed root is not misreported as a malformed transport frame. Commands without a living character fail explicitly; UI character actions are disabled when there is no mirrored root. Worker status includes rootId or null.

**Lifecycle limitations:** this is the existing lightweight AABB/R6-like rig, not native avatar loading. LoadCharacterAsync is a synchronous emulator subset, not genuine yielding avatar/asset loading; Backpack/PlayerGui resets, appearance loading, avatar descriptions and full Roblox death/animation semantics are absent. Lua signal callbacks remain cooperatively queued and can observe post-mutation state even when the host notification was emitted before removal. Peer Players admitted over BroadcastChannel do not receive replicated rigs, positions, stats or respawn state. Worker/probe/scenario sessions remain single-player and do not join the tab network.

## Audit findings and repairs

1. Bound raw message size, decoding shape, peer count, rate and path resolution before delivery. Added epoch/sequence/identity checks, explicit role/target checks and sticky duplicate-Server conflict behavior.
2. Replaced engine-wide realm guesses with scheduled coroutine context; made callback delivery realm-aware and separated require caches. Scheduling a callback/launch no longer temporarily changes the realm in a way that could leak after a queue-limit exception.
3. Corrected a review finding that conflated a Server-hosted **local Client** with a Server Script. Local Client loopback now works; Server Lua remains forbidden from FireServer. Added a combined-network runtime regression, not just separate-engine tests.
4. Added the bounded startup handshake wait so immediate LocalScript sends do not race peer discovery. Disposal cancels pending startup waiters.
5. Replaced empty-Model character loading with active-controller full-rig creation and stable Player ownership. Added disabled initial spawn, automatic/manual respawn, rapid-spawn budget and stop cleanup regressions.
6. Found that a destroyed root left PrimaryPart pointing outside the tree and could fail a Worker snapshot before respawn. References are cleared and Worker frames accept explicit null roots; tests cover destroyed roots/models and recovery.
7. Browser acceptance exposed missing root identity in the agent's Worker status envelope; added rootId/null metadata and tested it through authenticated REST/WebSocket routing.
8. Existing event-byte stress scripts used FireServer from Server context, which is now correctly rejected. Migrated these fixtures to a Server listener plus a real LocalScript sender. An intermediate unsupported BindableEvent fixture was rejected rather than counted as resource-exhaustion coverage; the corrected fixtures pass actual queue-budget tests.
9. Versioned replay observations to v2 and added an old-artifact rejection regression after reviewing compatibility with the new realm/lifecycle behavior.
10. Removed a browser-test timing assumption that the parent must capture the initial Worker root before the deliberately scheduled death. The test now waits for actual CharacterAdded generation evidence and a live root, so delayed first-frame delivery does not cause a false timeout.
11. Validated corrupt persisted session input and bounded UI room input, table snapshots in loopback, stale-peer expiration, retired-epoch rejection and reentrant lifecycle cleanup.

## Final acceptance checks

| Check | Result |
|---|---|
| `npm run typecheck` | PASS |
| `SBOX_REQUIRE_LUAU=1 npm test` — 22 test commands | PASS |
| `npm run build` | PASS; existing large-chunk warning remains |
| `git diff --check` | PASS |
| Script/LocalScript/task/callback realm checks, private source/ref guards, per-realm require cache | PASS |
| Full-rig auto/manual respawn, stable Player/stats, disabled initial spawn, spawn budget, lifecycle ordering and stop cleanup | PASS |
| Real Node BroadcastChannel routing, bound sender, unicast/broadcast, invalid identity/role/replay, payload/rate, duplicate Server, expiry/disconnect | PASS |
| Three actual browser tabs: one Server/two Clients, immediate startup ping/pong, target isolation, broadcast, stable local respawn and disconnect cleanup | PASS on development and production |
| Actual Worker no-character/null-root frames, automatic respawn mirror recovery, editor unchanged, no page errors | PASS on development and production |
| Stage 6 production scenario/replay/transaction/watchdog browser regressions | PASS |
| Live Worker and isolated probe allocation/data/tree/event-byte bounds, termination and recovery | PASS on development |
| Actual Roblox Studio/native client-server/multiplayer/respawn acceptance | NOT VERIFIED — Studio unavailable on this host |

Final responsiveness evidence: 290 parent timer ticks during the live-Worker runaway case; 152 during isolated-probe checks; 120 during the production Stage 6 scenario watchdog regression.

Persistent tests: `npm run test:stage7` and `tests/stage7.browser.mjs`; focused Node tests are part of `npm test`. Logs: `/tmp/stage7-tests.log`, `/tmp/stage7-build.log`, `/tmp/stage7-browser-dev.log`, `/tmp/stage7-browser-production.log`, `/tmp/stage7-stage6-browser.log`, `/tmp/stage7-worker-browser.log`, `/tmp/stage7-probe-browser.log`.

## Manual usage and remaining native acceptance

For same-origin tab simulation, open matching copies of a project in three tabs. Choose the same **Simulation room**, exactly one **Server + Local Client**, and **Client Only** in the other tabs. Start Server legacy Play first, then Clients. Inspect authenticated multiplayer diagnostics; do not interpret a handshake or a delivered callback as a gameplay pass. Interactive Worker is still single-player and intentionally does not silently switch to legacy/network mode.

On actual Roblox Studio, still verify separate server/client data models, server-private visibility, authoritative Instance identities and replication, remote argument/permission abuse cases, multi-client avatar movement, native CharacterRemoving/PlayerRemoving observations, LoadCharacterAsync yielding and UI resets, death/respawn and disconnect ordering. Stage 5 native acceptance remains open. None of those checks is replaced by the emulator evidence above.

**Completion boundary:** supported Stage 7 emulator protocol/realm/lifecycle improvements are implemented and audited. Full replicated/secure multiplayer and native parity are not implemented or claimed. Stage 8 requires separate user approval.
