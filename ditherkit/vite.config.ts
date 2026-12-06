import { existsSync } from "node:fs";
import { defineConfig } from "vite";
import { runAction, uxp, type UXP_Config } from "vite-uxp-plugin";
import react from "@vitejs/plugin-react";

import { config } from "./uxp.config";

const action = process.env.BOLT_ACTION;
const mode = process.env.MODE ?? "build";
process.env.VITE_BOLT_MODE = mode;
process.env.VITE_BOLT_WEBVIEW_UI = (config.webviewUi === true).toString();
process.env.VITE_BOLT_WEBVIEW_PORT = config.webviewReloadPort.toString();

if (action) runAction(config, action);

// Bolt exits successfully when the WebView workspace's dependencies are missing.
if (!action && !existsSync("webview-ui/node_modules/vite/package.json")) {
  throw new Error("Ditherkit WebView dependencies are missing. Run pnpm install from the repository root.");
}

const webviewOrigin = `http://localhost:${config.webviewReloadPort}`;
const buildConfig: UXP_Config = mode === "dev" ? {
  ...config,
  manifest: {
    ...config.manifest,
    requiredPermissions: {
      ...config.manifest.requiredPermissions,
      network: { domains: [`ws://localhost:${config.hotReloadPort}`, webviewOrigin] },
      webview: {
        ...config.manifest.requiredPermissions?.webview,
        domains: [webviewOrigin],
        enableMessageBridge: "localAndRemote",
      },
    },
  },
} : config;

export default defineConfig({
  plugins: [
    uxp(buildConfig, mode),
    react(),
  ],
  build: {
    sourcemap: mode && ["dev", "build"].includes(mode) ? "inline" : false,
    minify: false,
    emptyOutDir: true,
    rollupOptions: {
      external: [
        "photoshop", 
        "uxp",
        "fs",
        "os",
        "path",
        "process",
        "shell",
      ],
      output: {
        // format: "cjs",
        format: "iife", // Needed for Webview UI in Vue to prevent global overrides
      },
    },
  },
  publicDir: "public",
});
