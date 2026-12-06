import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "../main-webview";
import type { DitherkitAPI } from "../api-types";
import { createMockApi } from "./mock-api";

declare global {
  interface Window {
    configureDitherkitHarness?: (api: DitherkitAPI) => void;
  }
}

// Browser harness: the real panel against a fake Photoshop. ?theme=light|darkest switches the host theme.
const api = createMockApi();
window.configureDitherkitHarness?.(api);
ReactDOM.createRoot(document.getElementById("app") as HTMLElement).render(
  <React.StrictMode>
    <App api={api} />
  </React.StrictMode>,
);
