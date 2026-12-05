import assert from "node:assert/strict";
import { resolve } from "node:path";
import { NativeStudioBackend, nativeConfig } from "../server/nativeStudio";
import type { NativeCall } from "../shared/nativeStudio";
const config = (mode = "") => ({
  enabled: true,
  command: process.execPath,
  args: [resolve("tests/fixtures/nativeMcp.mjs"), mode],
  reason: "TEST FIXTURE, NOT STUDIO",
});
const disabled = new NativeStudioBackend(nativeConfig({}));
assert.equal(disabled.status().state, "disabled");
await assert.rejects(() => disabled.connect(), /disabled/);
assert.equal(
  nativeConfig({ SBOX_STUDIO_MCP_ENABLED: "1" }, "linux").enabled,
  false,
);
assert.throws(
  () =>
    nativeConfig({
      SBOX_STUDIO_MCP_ENABLED: "1",
      SBOX_STUDIO_MCP_CONFIG: '{"command":"node","env":{}}',
    }),
  /only command/,
);
const backend = new NativeStudioBackend(config(), {
  connectMs: 5000,
  requestMs: 700,
});
try {
  const connected = await backend.connect();
  assert.equal(connected.state, "ready");
  assert.equal(connected.nativeStudioVerified, false);
  const identity = {
    connectionId: connected.connectionId!,
    catalogRevision: connected.catalogRevision!,
  };
  const call = (overrides: Partial<NativeCall> = {}) =>
    backend.call({
      action: "call",
      ...identity,
      tool: "execute_luau",
      context: {
        target: "roblox-studio",
        studioId: "studio-A",
        datamodel: "server",
      },
      parameters: { code: "return 42" },
      acknowledgeMutation: true,
      ...overrides,
    });
  const studios = await backend.listStudios(identity);
  assert.equal(studios.status, "returned");
  assert.equal(
    backend.catalogView().tools.find((t) => t.name === "upload_asset")?.allowed,
    false,
  );
  await assert.rejects(
    () => call({ tool: "upload_asset" as NativeCall["tool"] }),
    /not allowed/,
  );
  await assert.rejects(
    () => call({ acknowledgeMutation: false }),
    /acknowledgeMutation/,
  );
  await assert.rejects(() => call({ parameters: { code: 23 } }), /schema/);
  await assert.rejects(
    () => call({ parameters: { code: "a", studio_id: "studio-B" } }),
    /only through/,
  );
  await assert.rejects(() => call({ catalogRevision: "stale" }), /Stale/);
  await assert.rejects(
    () =>
      call({
        context: {
          target: "roblox-studio",
          studioId: "studio-B",
          datamodel: "server",
        },
      }),
    /schema/,
  );
  await assert.rejects(
    () =>
      call({
        context: {
          target: "roblox-studio",
          studioId: "studio-A",
          datamodel: "studio",
        },
      }),
    /explicit edit/,
  );
  await assert.rejects(() => call({ tool: "multi_edit" }), /edit-only/);
  await assert.rejects(
    () => call({ tool: "script_read", parameters: {} }),
    /cannot enforce/,
  );
  await assert.rejects(
    () =>
      call({
        tool: "save_place",
        parameters: {},
        context: {
          target: "roblox-studio",
          studioId: "studio-A",
          datamodel: "studio",
        },
      }),
    /acknowledgeSave/,
  );
  const saved = await call({
    tool: "save_place",
    parameters: {},
    context: {
      target: "roblox-studio",
      studioId: "studio-A",
      datamodel: "studio",
    },
    acknowledgeSave: true,
  });
  assert.equal(saved.status, "returned");
  const result = await call();
  assert.equal(result.status, "returned");
  assert.ok(result.result);
  assert.equal(
    JSON.parse((result.result!.content as { text: string }[])[0].text).args
      .datamodel_type,
    "Server",
  );
  assert.equal(
    (await call({ parameters: { code: "error" } })).status,
    "upstream_error",
  );
  const pending = call({ parameters: { code: "hang" } });
  await assert.rejects(() => call(), /busy/);
  const timeout = await pending;
  assert.equal(timeout.status, "outcome_unknown");
  assert.equal(timeout.mayHaveExecuted, true);
  assert.equal(backend.status().state, "error");
  await backend.connect();
  await assert.rejects(() => call(), /Stale/);
  const now = backend.status();
  const fresh = {
    ...identity,
    connectionId: now.connectionId!,
    catalogRevision: now.catalogRevision!,
  };
  const abort = new AbortController();
  const cancelled = backend.call(
    {
      action: "call",
      ...fresh,
      tool: "execute_luau",
      parameters: { code: "hang" },
      acknowledgeMutation: true,
      context: {
        target: "roblox-studio",
        studioId: "studio-A",
        datamodel: "client",
      },
    },
    abort.signal,
  );
  abort.abort();
  assert.equal((await cancelled).status, "outcome_unknown");
  await backend.disconnect();
  assert.equal(backend.status().state, "disconnected");
  await assert.rejects(
    () => backend.dispatch({ action: "connect", command: "malicious" }),
    /host-only/,
  );
} finally {
  await backend.disconnect();
}
for (const mode of ["duplicate", "catalog-hang"]) {
  const b = new NativeStudioBackend(config(mode), {
    connectMs: mode === "catalog-hang" ? 700 : 5000,
    requestMs: 700,
  });
  try {
    await assert.rejects(() => b.connect(), /initialize/);
    assert.equal(b.status().state, "error");
  } finally {
    await b.disconnect();
  }
}
for (const code of ["exit", "huge"]) {
  const b = new NativeStudioBackend(config(), {
    connectMs: 5000,
    requestMs: 700,
  });
  try {
    const identity = await b.connect();
    const result = await b.call({
      action: "call",
      connectionId: identity.connectionId!,
      catalogRevision: identity.catalogRevision!,
      tool: "execute_luau",
      context: {
        target: "roblox-studio",
        studioId: "studio-A",
        datamodel: "edit",
      },
      parameters: { code },
      acknowledgeMutation: true,
    });
    assert.equal(result.status, "outcome_unknown");
    assert.equal(b.status().state, "error");
  } finally {
    await b.disconnect();
  }
}
const preCancelled = new AbortController();
preCancelled.abort();
const before = new NativeStudioBackend(config());
try {
  await assert.rejects(() => before.connect(preCancelled.signal), /cancelled/);
  assert.equal(before.status().state, "disconnected");
} finally {
  await before.disconnect();
}
const racing = new NativeStudioBackend(config(), {
  connectMs: 5000,
  requestMs: 700,
});
try {
  const results = await Promise.allSettled([
    racing.connect(),
    racing.connect(),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
} finally {
  await racing.disconnect();
}
console.log(
  "Native Studio adapter: schema/target/consent/timeout/cancellation/lifecycle tests passed (mock MCP only, not native Studio).",
);
