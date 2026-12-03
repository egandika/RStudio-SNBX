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
  const [value, setValue] = useState(script.Source);
  useEffect(() => {
    setValue(script.Source);
    const connection = script
      .GetPropertyChangedSignal("Source")
      .Connect(() => setValue(script.Source));
    return () => connection.Disconnect();
  }, [script]);
  return (
    <Editor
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
  );
}
