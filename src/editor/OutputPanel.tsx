import { useEffect, useRef } from "react";
import { Terminal, Trash2 } from "lucide-react";
import type { OutputLog } from "../runtime/luaEngine";
export interface StudioLog extends Omit<OutputLog, "type"> {
  type: OutputLog["type"] | "system";
}
export function OutputPanel({
  logs,
  onClear,
}: {
  logs: StudioLog[];
  onClear: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current && list.current)
      list.current.scrollTop = list.current.scrollHeight;
  }, [logs.length]);
  return (
    <section className="output-panel">
      <div className="panel-title">
        <Terminal size={13} />
        OUTPUT<span>{logs.length} messages</span>
        <button onClick={onClear} aria-label="Clear Output">
          <Trash2 size={12} />
          Clear Output
        </button>
      </div>
      <div
        ref={list}
        className="output-list"
        onScroll={() => {
          const e = list.current!;
          follow.current = e.scrollHeight - e.scrollTop - e.clientHeight < 30;
        }}
      >
        {!logs.length && (
          <div className="empty-output">
            Output siap. Jalankan Play untuk melihat print, warn, dan error dari
            script.
          </div>
        )}
        {logs.map((log, i) => (
          <div className={"log-row " + log.type} key={i}>
            <time>{new Date(log.timestamp).toLocaleTimeString()}</time>
            <span>{log.message}</span>
            <small>
              {log.scriptName}
              {log.line ? `:${log.line}` : ""}
            </small>
          </div>
        ))}
      </div>
    </section>
  );
}
