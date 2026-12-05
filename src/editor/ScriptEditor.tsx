import { useLuauDiagnostics } from "./useLuauDiagnostics";
import type { AnalysisContext, AnalysisNode } from "../../shared/analysisContext";
import { LuaSourceContainer as SourceContainer, type RBXInstance } from "../runtime/instance";
import { useEffect, useState } from "react";
import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "monaco-editor/esm/vs/basic-languages/lua/lua.contribution";
import EditorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import type { LuaSourceContainer } from "../runtime/instance";
self.MonacoEnvironment = { getWorker: () => new EditorWorker() };
loader.config({ monaco });
export function ScriptEditor({
  script,
  onChange,
}: {
  script: LuaSourceContainer;
  onChange: () => void;
}) {
  const [editor, setEditor] =
    useState<monaco.editor.IStandaloneCodeEditor | null>(null);
  const [value, setValue] = useState(script.Source);
  useEffect(() => {
    setValue(script.Source);
    const connection = script
      .GetPropertyChangedSignal("Source")
      .Connect(() => setValue(script.Source));
    return () => connection.Disconnect();
  }, [script]);
  const [context, setContext] = useState<AnalysisContext>(() => snapshot(script));
  useEffect(() => {
    const refresh = () => {
      const next = snapshot(script);
      setContext(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    };
    refresh();
    const timer = setInterval(refresh, 500);
    return () => clearInterval(timer);
  }, [script]);
  const diagnosticStatus = useLuauDiagnostics(editor, value, script.Id, context);
  return (
    <div
      style={{
        height: "100%",
        display: "flex",
        flexDirection: "column",
        minHeight: 0,
      }}
    >
      <div
        role="status"
        style={{
          fontSize: 11,
          padding: "4px 10px",
          color: "#b6c2d2",
          background: "#171e2a",
        }}
      >
        {diagnosticStatus}
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        <Editor
          onMount={setEditor}
          path={`instance://${script.Id}.lua`}
          language="lua"
          theme="vs-dark"
          value={value}
          onChange={(text) => {
            script.Source = text ?? "";
            setValue(script.Source);
            onChange();
          }}
          loading={
            <div className="editor-loading">Loading local Monaco editor…</div>
          }
          options={{
            automaticLayout: true,
            fontSize: 13,
            minimap: { enabled: false },
            scrollBeyondLastLine: false,
            tabSize: 4,
            padding: { top: 16 },
            wordWrap: "on",
          }}
        />
      </div>
    </div>
  );
}

/** Inert tree data only; the server applies its own size/class/path validation. */
function snapshot(script: LuaSourceContainer): AnalysisContext {
  let root: RBXInstance = script;
  while (root.Parent) root = root.Parent;
  function node(instance: RBXInstance): AnalysisNode {
    return { id: instance.Id, name: instance.Name, className: instance.ClassName,
      ...(instance instanceof SourceContainer ? {source: instance.Source} : {}),
      children: instance.GetChildren().map(node) };
  }
  return {tree: node(root), scriptId: script.Id};
}
