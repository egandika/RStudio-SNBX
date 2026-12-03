import {
  Play,
  Square,
  Save,
  FolderOpen,
  Download,
  Plus,
  Bot,
  Box,
} from "lucide-react";
import type { SessionRole } from "../multiplayer/session";
import type { PlaytestState } from "../runtime/playtest";
export const insertClasses = [
  "Part",
  "Script",
  "LocalScript",
  "RemoteEvent",
  "Folder",
] as const;
export type InsertClass = (typeof insertClasses)[number];
interface Props {
  state: PlaytestState;
  connected: boolean;
  bridgeId?: string;
  busy: boolean;
  role: SessionRole;
  room: string;
  onRole: (role: SessionRole) => void;
  onRoom: (room: string) => void;
  onPlay: () => void;
  onStop: () => void;
  onInsert: (kind: InsertClass) => void;
  onSave: () => void;
  onLoad: () => void;
  onExport: () => void;
  onBot: () => void;
}
export function Toolbar(p: Props) {
  const editing = p.state === "edit";
  return (
    <header className="editor-toolbar">
      <div className="toolbar-top">
        <div className="brand">
          <Box size={24} />
          <div>
            <strong>
              RStudio <span>Sandbox</span>
            </strong>
            <small>STUDIO / PHASE 05</small>
          </div>
        </div>
        <div className="play-controls">
          <button
            className="play-button"
            disabled={!editing || p.busy}
            onClick={p.onPlay}
          >
            <Play size={14} />
            Play
          </button>
          <button className="stop-button" disabled={editing} onClick={p.onStop}>
            <Square size={14} />
            Stop
          </button>
          <span className={"status " + (p.state === "playing" ? "live" : "")}>
            {p.state.toUpperCase()}
          </span>
        </div>
        <span
          className={"mcp-status " + (p.connected ? "connected" : "")}
          title={
            p.bridgeId
              ? `Browser bridge connected: ${p.bridgeId}`
              : "Agent bridge disconnected"
          }
        >
          <i />
          MCP / REST · {p.connected ? "Connected" : "Disconnected"}
        </span>
      </div>
      <div className="toolbar-actions">
        <div className="insert-actions">
          {insertClasses.map((kind) => (
            <button
              key={kind}
              disabled={!editing || p.busy}
              onClick={() => p.onInsert(kind)}
            >
              <Plus size={12} />
              {kind}
            </button>
          ))}
        </div>
        <div className="file-actions">
          <button disabled={!editing || p.busy} onClick={p.onSave}>
            <Save size={13} />
            Save Project
          </button>
          <button disabled={!editing || p.busy} onClick={p.onLoad}>
            <FolderOpen size={13} />
            Load Project
          </button>
          <button disabled={!editing || p.busy} onClick={p.onExport}>
            <Download size={13} />
            Export .rbxlx
          </button>
        </div>
        <div className="session-actions">
          <select
            aria-label="Simulation role"
            disabled={!editing}
            value={p.role}
            onChange={(e) => p.onRole(e.target.value as SessionRole)}
          >
            <option value="server">Server + Local Client</option>
            <option value="client">Client Only</option>
          </select>
          <input
            aria-label="Simulation room"
            title="Same room and project in each tab; one Server per room"
            value={p.room}
            disabled={!editing}
            onChange={(e) => p.onRoom(e.target.value)}
          />
          <button disabled={p.state !== "playing"} onClick={p.onBot}>
            <Bot size={14} />
            Test Bot Walk
          </button>
        </div>
      </div>
    </header>
  );
}
