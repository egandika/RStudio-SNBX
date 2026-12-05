import { agentBridgePlugin } from "./server/mcpServer";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react(), agentBridgePlugin()],
  server: {
    host: "0.0.0.0",
    port: 5173,
    allowedHosts: [".e2b.app"],
    watch: { ignored: ["**/exports/**"] },
    strictPort: true,
  },
  preview: {
    host: "0.0.0.0",
    port: 4173,
  },
  build: {
    target: "esnext",
    outDir: "dist",
    sourcemap: true,
    manifest: true,
    rollupOptions: {
      output: { manualChunks: { three: ["three"], lua: ["wasmoon"] } },
    },
  },
  optimizeDeps: {
    // Wasmoon is CommonJS; prebundle JS while Vite handles the explicit WASM URL.
    include: ["wasmoon"],
  },
});
