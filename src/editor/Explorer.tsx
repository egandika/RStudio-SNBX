import { useState } from "react";
import {
  Box,
  ChevronDown,
  ChevronRight,
  Code,
  Folder,
  Globe,
  Layers,
  MousePointer,
  Radio,
  Trash2,
  Users,
  Heart,
  Hash,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import {
  DataModel,
  LuaSourceContainer,
  RBXInstance,
} from "../runtime/instance";
function icon(instance: RBXInstance): LucideIcon {
  if (instance.IsA("BasePart")) return Box;
  if (instance.IsA("LuaSourceContainer")) return Code;
  switch (instance.ClassName) {
    case "DataModel":
      return Globe;
    case "Workspace":
      return Layers;
    case "Players":
    case "Player":
      return Users;
    case "RemoteEvent":
      return Radio;
    case "Humanoid":
      return Heart;
    case "ClickDetector":
      return MousePointer;
    case "IntValue":
    case "StringValue":
    case "BoolValue":
      return Hash;
    default:
      return Folder;
  }
}
interface Props {
  game: DataModel;
  selected: RBXInstance | null;
  onSelect: (instance: RBXInstance) => void;
  onOpen: (script: LuaSourceContainer) => void;
  onDelete: () => void;
  disabled?: boolean;
}
export function Explorer(p: Props) {
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const toggle = (id: string) =>
    setCollapsed((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const render = (instance: RBXInstance, depth: number): React.ReactNode => {
    const Icon = icon(instance),
      children = instance.GetChildren(),
      closed = collapsed.has(instance.Id);
    return (
      <div key={instance.Id}>
        <div
          className={
            "explorer-row " + (p.selected === instance ? "selected" : "")
          }
          style={{ paddingLeft: depth * 13 + 5 }}
        >
          <button
            className="collapse-button"
            aria-label={`${closed ? "Expand" : "Collapse"} ${instance.Name}`}
            disabled={!children.length}
            onClick={() => toggle(instance.Id)}
          >
            {children.length ? (
              closed ? (
                <ChevronRight size={12} />
              ) : (
                <ChevronDown size={12} />
              )
            ) : null}
          </button>
          <button
            className="instance-button"
            onClick={() => p.onSelect(instance)}
            onDoubleClick={() => {
              if (instance instanceof LuaSourceContainer) p.onOpen(instance);
            }}
          >
            <Icon size={14} />
            <span>{instance.Name}</span>
            <small>{instance.ClassName}</small>
          </button>
        </div>
        {!closed && children.map((child) => render(child, depth + 1))}
      </div>
    );
  };
  return (
    <aside className="explorer">
      <div className="panel-title">
        <Layers size={13} />
        EXPLORER<span>{p.game.GetDescendants().length + 1}</span>
        <button
          aria-label="Delete selected instance"
          disabled={
            p.disabled ||
            !p.selected ||
            p.selected === p.game ||
            p.selected.Parent === p.game
          }
          onClick={p.onDelete}
        >
          <Trash2 size={13} />
        </button>
      </div>
      <div className="tree-list">{render(p.game, 0)}</div>
    </aside>
  );
}
