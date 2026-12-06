import {
  acceptsWebviewOrigin,
  connectHost,
  createHostRequests,
  STARTUP_MS,
} from "./shared/webview-bridge";
import type { WebviewAPI } from "../webview-ui/src/webview";
import { api } from "./api/api";

interface UXPWebview extends HTMLElement {
  src: string;
  postMessage(message: object): void;
}

type ThemeSignal = {
  addListener(listener: () => void): void;
  removeListener?(listener: () => void): void;
};

export function mountWebview(app: HTMLElement) {
  const dev = import.meta.env.VITE_BOLT_MODE === "dev";
  const url = dev
    ? `http://localhost:${import.meta.env.VITE_BOLT_WEBVIEW_PORT}/`
    : "plugin:/webview-ui/main.html";
  const status = document.createElement("div");
  status.className = "bridge-status";
  status.setAttribute("role", "status");
  const message = document.createElement("div");
  status.appendChild(message);
  const retry = document.createElement("button");
  retry.textContent = "Retry";
  status.appendChild(retry);
  app.appendChild(status);

  const requests = createHostRequests(api);
  let view: UXPWebview | undefined;
  let connection: ReturnType<typeof connectHost> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let themeUpdate = 0;
  const theme = (document as Document & { theme?: { onUpdated?: ThemeSignal } }).theme?.onUpdated;

  function notify<K extends keyof WebviewAPI>(name: K, ...args: Parameters<WebviewAPI[K]>) {
    connection?.notify(name, ...args);
  }

  function updateTheme() {
    const current = connection;
    const session = current?.session;
    if (!session) return;
    const update = ++themeUpdate;
    void api.getColorScheme().then((scheme) => {
      if (themeUpdate === update && connection === current && current.session === session) {
        notify("updateColorScheme", scheme);
      }
    }).catch(() => { /* The guest can use its default theme. */ });
  }

  function removeView() {
    clearTimeout(timeout);
    connection?.dispose();
    connection = undefined;
    if (view) {
      view.removeEventListener("loadstart", onLoadStart);
      view.removeEventListener("loaderror", onLoadError);
      view.remove();
      view = undefined;
    }
  }

  function fail(text: string) {
    removeView();
    message.textContent = text;
    status.style.display = "block";
    retry.style.display = "inline-block";
  }

  function onLoadError() {
    fail(dev
      ? "Ditherkit could not load the panel. Check that the local dev server is running."
      : "Ditherkit could not load the panel. Retry to load it again.");
  }

  function connecting() {
    clearTimeout(timeout);
    message.textContent = "Connecting Ditherkit to Photoshop…";
    status.style.display = "block";
    retry.style.display = "none";
    timeout = setTimeout(() => fail("Ditherkit could not connect to Photoshop. Retry to reconnect."), STARTUP_MS);
  }

  function onLoadStart() {
    const wasReady = Boolean(connection?.session);
    connection?.reset();
    if (wasReady) connecting();
  }

  function start() {
    if (disposed) return;
    removeView();
    connecting();
    try {
      const webview = document.createElement("webview") as UXPWebview;
      webview.className = "webview-ui";
      if (dev) webview.setAttribute("uxpAllowInspector", "true");
      view = webview;
      webview.addEventListener("loadstart", onLoadStart);
      webview.addEventListener("loaderror", onLoadError);
      connection = connectHost({
        window,
        source: webview,
        acceptsOrigin: (origin) => acceptsWebviewOrigin(url, origin),
        postMessage: (data) => webview.postMessage(data),
      }, requests, () => {
        clearTimeout(timeout);
        status.style.display = "none";
        updateTheme();
      });
      webview.src = url;
      if (view === webview) app.appendChild(webview);
    } catch {
      onLoadError();
    }
  }

  retry.addEventListener("click", start);
  theme?.addListener(updateTheme);
  start();

  return {
    notify,
    dispose() {
      if (disposed) return;
      disposed = true;
      retry.removeEventListener("click", start);
      theme?.removeListener?.(updateTheme);
      removeView();
      status.remove();
    },
  };
}
