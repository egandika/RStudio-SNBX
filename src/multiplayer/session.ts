export type SessionRole = "server" | "client";
export interface TabSession {
  id: string;
  userId: number;
  name: string;
  room: string;
  role: SessionRole;
}
const key = "rstudio-sbox-session";
let current: TabSession | undefined;
/** sessionStorage is tab-scoped. A per-document suffix also handles browser Duplicate Tab copying storage. */
export function getTabSession(): TabSession {
  if (current) return current;
  const uuid = () =>
    globalThis.crypto?.randomUUID?.() ??
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let stored: Partial<TabSession> = {};
  try {
    stored = JSON.parse(sessionStorage.getItem(key) ?? "{}");
  } catch {
    /* Storage may be disabled. In-memory sessions still work. */
  }
  const id = `${typeof stored.id === "string" ? stored.id.split("/")[0] : uuid()}/${uuid()}`;
  const hash = [...id].reduce(
    (h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0,
    0,
  );
  current = {
    id,
    userId: (hash % 2000000000) + 1,
    name: `Player_${id.slice(-6)}`,
    room: typeof stored.room === "string" ? stored.room : "default",
    role: stored.role === "client" ? "client" : "server",
  };
  persist();
  return current;
}
function persist() {
  try {
    sessionStorage.setItem(key, JSON.stringify(current));
  } catch {
    /* Private/sandboxed storage can be unavailable. */
  }
}
export function configureSession(update: {
  room?: string;
  role?: SessionRole;
}): TabSession {
  const session = getTabSession();
  if (update.room !== undefined) session.room = update.room.trim() || "default";
  if (update.role) session.role = update.role;
  persist();
  return session;
}
