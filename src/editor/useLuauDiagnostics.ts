import { useEffect, useState } from "react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import type { AnalysisContext } from "../../shared/analysisContext";
import type { LuauAnalysis } from "../../shared/luauDiagnostics";

/** Debounced original-source checks. Abort + revision guards prevent stale markers. */
export function useLuauDiagnostics(
  editor: monaco.editor.IStandaloneCodeEditor | null,
  source: string,
  scriptId: string,
  context: AnalysisContext,
): string {
  const [status, setStatus] = useState("Luau: waiting for analyzer");
  const [model, setModel] = useState<monaco.editor.ITextModel | null>(null);
  useEffect(() => {
    setModel(editor?.getModel() ?? null);
    const connection = editor?.onDidChangeModel(() =>
      setModel(editor.getModel()),
    );
    return () => connection?.dispose();
  }, [editor]);
  useEffect(() => {
    if (!model || model.uri.toString() !== `instance://${scriptId}.lua`) return;
    const controller = new AbortController();
    let live = true;
    const revision = model.getVersionId();
    const current = () =>
      live &&
      !model.isDisposed() &&
      model.getVersionId() === revision &&
      model.getValue() === source &&
      editor?.getModel() === model;
    monaco.editor.setModelMarkers(model, "native-luau", []);
    setStatus("Luau: checking pinned Roblox API + bounded snapshot…");
    const timer = setTimeout(async () => {
      try {
        const config = await fetch("/api/agent/browser-config", {
          headers: { "X-Sbox-Browser": "1" },
          signal: controller.signal,
        });
        if (!config.ok) throw new Error("Analyzer bridge unavailable");
        const { token } = await config.json();
        const response = await fetch("/api/agent/sbox_analyze_script", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Sbox-Browser": "1",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ source, context }),
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Analyzer request failed");
        const data = (await response.json()) as { result: LuauAnalysis };
        if (!current()) return;
        const result = data.result;
        if (!result || !Array.isArray(result.diagnostics))
          throw new Error("Invalid analyzer response");
        monaco.editor.setModelMarkers(
          model,
          "native-luau",
          result.diagnostics.filter(d => !d.scriptId || d.scriptId === scriptId).map((d) => ({
            startLineNumber: d.line,
            endLineNumber: d.line,
            startColumn: d.column,
            endColumn: d.column + 1,
            severity:
              d.severity === "error"
                ? monaco.MarkerSeverity.Error
                : monaco.MarkerSeverity.Warning,
            message: d.message,
            code: d.code,
            source: "Luau / pinned Roblox API",
          })),
        );
        setStatus(
          `Luau: ${result.status}${result.message ? ` — ${result.message}` : ""} · ${result.robloxApiTypes === "pinned" ? "pinned Roblox API" : "Roblox API unverified"} · ${result.contextStatus ?? "no context"} · ${result.diagnostics.filter(d => d.scriptId && d.scriptId !== scriptId).length} diagnostics in other scripts`,
        );
      } catch (error) {
        if (current() && !controller.signal.aborted)
          setStatus(
            `Luau: unavailable — ${error instanceof Error ? error.message : String(error)}`,
          );
      }
    }, 450);
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
      if (!model.isDisposed())
        monaco.editor.setModelMarkers(model, "native-luau", []);
    };
  }, [editor, model, source, scriptId, context]);
  return status;
}
