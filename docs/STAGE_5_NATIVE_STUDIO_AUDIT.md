# Stage 5 — native Studio adapter and explicit execution context

Date: 2026-12-02.

**Adapter implementation and automated integration audit passed. Real Roblox Studio acceptance is BLOCKED / NOT VERIFIED:** this host is Linux and has no Roblox Studio executable. The fixture is a real stdio MCP process, but it is not Studio. Nothing in this report establishes native gameplay correctness, native import/export fidelity, multiplayer correctness, or a security boundary for hostile projects. Stage 6 has not been started. No commit, push or merge was performed.

## Research and implementation choice

Reviewed the official [Studio MCP guide](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/studio/mcp.md) through GitHub. The integrated Studio MCP service supports explicit `studio_id`, discovery with `list_roblox_studios`, and explicit Edit/Server/Client arguments for tools such as `execute_luau`. `multi_edit` is Edit-only. `save_place` behaves like File > Save: it can overwrite a local place or create a place version, but does not publish; an unsaved place needs a first manual save. Exact tool argument schemas are discovered from the running service, not inferred from examples. The older [standalone Rust MCP repository](https://github.com/Roblox/studio-rust-mcp-server) is archived and is not the adapter target.

### Delivered contract

- `sbox_native_studio` is a separate server-side REST/MCP tool. It never enters browser routing or falls back to the emulator. Browser execution rejects it explicitly.
- Disabled by default; trusted host configuration alone can select the stdio command. Agent arguments cannot set command, arguments, environment or working directory. SDK default environment filtering is retained; stderr is drained, not logged.
- Actions: `status`, `connect`, `catalog`, `list_studios`, `call`, `disconnect`. Native status is also visible in authenticated `GET /api/agent` discovery, separately from emulator capabilities.
- Handshake and paginated live schema discovery precede calls. Calls require the current `connectionId` and `catalogRevision`; reconnect invalidates old identities even if schemas match.
- Targeted calls require `{target:"roblox-studio",studioId,datamodel}`. Parameters cannot override `studio_id` or `datamodel_type`. Upstream schema must declare explicit Studio targeting. Arguments are validated against that schema before sending.
- Realms: `edit`, `server`, `client` map to `Edit`, `Server`, `Client` only when the upstream schema declares `datamodel_type`. `studio` means whole-Studio / tool-defined scope, **not** an isolated execution realm. Unsupported realm selection fails rather than being silently ignored. `get_studio_state`, `start_stop_play`, and `save_place` use whole-Studio scope; `execute_luau` requires an explicit realm and `multi_edit` requires Edit.
- Client realm selection does not prove which player/client was selected. Responses explicitly mark `clientIdentityVerified:false`. Multi-client identity verification belongs to later native/multiplayer acceptance work.
- Allowlist: Studio discovery, state, script read/search/grep, game-tree search, instance inspection, console output, Luau execution, multi-edit, play control, and save. Other advertised tools remain denied even if the upstream service exposes them. No arbitrary asset upload, publishing, HTTP, input automation or subagent tools are forwarded.
- Mutations/execution require `acknowledgeMutation:true`; save additionally requires `acknowledgeSave:true`. These flags are explicit caller acknowledgements, not a separate human-approval system or a security barrier against a privileged token holder. Luau execution itself can have arbitrary project-side effects.
- The existing bearer/origin guard protects all native actions; the narrower browser credential cannot connect to or control Studio. Do not expose the bridge to untrusted users or networks.
- One native operation at a time, no command queue, no automatic retry. Timeouts, cancellation, oversize results and transport loss after dispatch yield `outcome_unknown` / `mayHaveExecuted:true`, invalidate the connection and require inspection before another mutation. An upstream tool error is preserved as `upstream_error`, not mistaken for rollback.
- Disconnect closes the MCP child transport; it does not promise to stop Studio, stop a running playtest, cancel an already dispatched native action or undo edits. SDK process cleanup may take several seconds beyond a request deadline.
- Native results are labeled untrusted tool data. `returned` means a response arrived; it is not a gameplay verdict. `nativeStudioVerified:false` and `gameplayVerdict:"not-evaluated"` remain explicit.

### Bounds and trust assumptions

10-second handshake/catalog deadline; 30-second call deadline without progress-based extension; 256 KiB call payload; 4 MiB transport message/result ceiling; 1 MiB aggregate catalog; 128 tools; eight catalog pages, rejecting duplicate tools and repeated cursors. Payloads also have depth/entry bounds. Catalog/schema compilation is synchronous: deadlines do not preempt CPU work in schema validation. The local executable and its schemas are trusted host software; these limits do not provide hostile-process containment. Reconnect to refresh a changed upstream catalog. Live schemas fail closed if incompatible; this is not a promise that every future Studio version is supported.

## Local usage (on the Studio machine)

1. Update Roblox Studio, open a disposable copy of a place, then enable **Assistant → … → Manage MCP Servers → Enable Studio as MCP server**.
2. Set `SBOX_STUDIO_MCP_ENABLED=1` in the environment of the Vite server and start it with your normal authenticated bridge configuration. The default local command is:
   - Windows: `cmd.exe /c %LOCALAPPDATA%\Roblox\mcp.bat`
   - macOS: `/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP`
3. A trusted administrator can override via `SBOX_STUDIO_MCP_CONFIG`, a JSON object containing only `command` and optional string-array `args`. Do not accept this configuration from a project or remote agent. Linux has no automatic native backend.
4. Call `sbox_native_studio` through the existing authenticated REST `/api/agent/sbox_native_studio` or MCP transport. Start with `{"action":"status"}`, then `{"action":"connect"}`, then `{"action":"catalog"}`. Use `list_studios` with the returned connection identity and explicitly choose the intended Studio ID. Do not guess a Studio ID.
5. Build tool parameters from the discovered schema. For example, after discovery:

```json
{
  "action": "call",
  "connectionId": "COPY_CURRENT_CONNECTION_ID",
  "catalogRevision": "COPY_CURRENT_CATALOG_REVISION",
  "tool": "execute_luau",
  "context": {
    "target": "roblox-studio",
    "studioId": "COPY_DISCOVERED_STUDIO_ID",
    "datamodel": "edit"
  },
  "parameters": { "code": "print(game.PlaceId)" },
  "acknowledgeMutation": true
}
```

The `parameters` example is illustrative: use the actual live schema's code field and required arguments. Do not send the identity labels literally. `catalog` returns schemas and policy decisions without pretending unavailable tools exist. `list_studios` returns upstream content inside a labeled native envelope. The existing stdio-to-REST proxy supports this tool and deliberately does not inject `SBOX_BROWSER_ID` into native calls.

## Audits performed and repairs

1. Typecheck exposed an asynchronous state-narrowing issue; the post-cleanup concurrent-connect recheck now reads a fresh status snapshot.
2. Integration review found that the stdio proxy's default browser-ID injection would contaminate native requests; native calls now bypass that injection.
3. Added subprocess fixture and adapter regressions for disabled/unsupported-host configuration, denied process configuration, actual handshake/discovery, allowed/denied tools, schema rejection, explicit target/realm enforcement, missing consent, save consent, stale identities, upstream errors, concurrent calls, timeout, cancellation, process exit, oversized output, catalog failure/hang, reconnect and concurrent connection attempts.
4. REST integration proves native requests work without a browser, missing/invalid calls fail, and browser credentials cannot reach native controls. Modern MCP tool invocation returns native status. Existing Streamable HTTP, SSE and stdio discovery each include the ninth tool and still pass.
5. Re-ran the focused tests and full regression suite after repairs.

### Final automated results

| Check | Result |
|---|---|
| `npm run typecheck` | PASS |
| `SBOX_REQUIRE_LUAU=1 npm test` — 18 test commands | PASS |
| `npm run build` | PASS; existing large-chunk warning remains |
| `git diff --check` | PASS |
| Native SDK stdio mock / lifecycle / policy regressions | PASS, not Studio verification |
| REST authorization, no-browser routing and MCP integration | PASS |
| Actual Studio handshake, Edit/Server/Client execution, save and gameplay | BLOCKED — Studio unavailable on this Linux host |

Logs from this run: `/tmp/stage5-tests.log`, `/tmp/stage5-build.log`. The persistent regression is `npm run test:native-adapter` and is included in `npm test`.

## Mandatory native acceptance still outstanding

On supported Windows/macOS with actual Studio, record Studio version and discovered schemas; verify Studio/place identity with two open disposable places; verify Edit edits do not target the wrong place; start play and inspect state before executing Server and Client snippets; inspect actual console/output and client identity; verify missing consent causes no change; save a disposable already-saved local file and inspect it manually; test bridge disconnect during an operation without assuming rollback or play-stop; reconnect and inspect for partial effects. Do not repeat unknown-outcome mutations blindly. Team Create/cloud-version save, simultaneous clients, real gameplay fidelity and native XML/Rojo roundtrip need their own explicit evidence.

**Conclusion:** Stage 5's adapter/software audit is complete within this environment. End-to-end native acceptance remains open, not silently counted as passed. Stage 6 requires separate user approval.
