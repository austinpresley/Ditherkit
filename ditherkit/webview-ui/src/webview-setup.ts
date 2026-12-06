import { id } from "../../uxp.config";
import { bridgeMethods, connectGuest, type BridgeMethod } from "../../src/shared/webview-bridge";
import type { DitherkitAPI } from "./api-types";
import { batchProgress, documentChanged, updateColorScheme } from "./webview-api";

type UXPHost = { postMessage(data: object): void };

// Bolt appends "_ps" to the manifest ID in a Photoshop CCX.
export function initWebview(options: { onReady(): void; onTimeout(): void }) {
  const host = (window as Window & { uxpHost?: UXPHost }).uxpHost;
  if (!host) return;

  const bridge = connectGuest({
    window,
    source: host,
    acceptsOrigin: (origin) => origin === id || origin === `${id}_ps`,
    postMessage: (data) => host.postMessage(data),
  }, {
    ...options,
    onEvent(name, args) {
      if (name === "updateColorScheme") updateColorScheme(args[0] as Parameters<typeof updateColorScheme>[0]);
      if (name === "documentChanged" && typeof args[0] === "string") documentChanged(args[0]);
      if (name === "batchProgress" && typeof args[0] === "number" && typeof args[1] === "number") {
        batchProgress(args[0], args[1]);
      }
    },
  });

  const api = Object.fromEntries(
    (Object.keys(bridgeMethods) as BridgeMethod[]).map((method) => [
      method,
      (...args: unknown[]) => {
        const reply = bridge.request(method, args);
        // Some UI calls are fire-and-forget. Callers that await still receive the error.
        void reply.catch(() => {});
        return reply;
      },
    ]),
  ) as unknown as DitherkitAPI;

  return { api, dispose: bridge.dispose };
}
