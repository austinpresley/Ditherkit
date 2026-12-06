import { disposeNotifications, setListeners, setPanelVisible } from "./api/photoshop";
import { uxp } from "./globals";
import { mountWebview } from "./webview-setup-host";

export function mountPanel(app: HTMLElement) {
  const panel = mountWebview(app);
  let visible = true;

  // Photoshop reports repeated shows and hides as uxpcommand on the plugin document.
  function onPanelCommand(event: Event) {
    const { commandId } = event as Event & { commandId?: string };
    if (commandId === "uxphidepanel" && visible) {
      visible = false;
      setPanelVisible(false);
    }
    if (commandId === "uxpshowpanel" && !visible) {
      visible = true;
      setPanelVisible(true);
      panel.notify("documentChanged", "uxpshowpanel");
    }
  }

  document.addEventListener("uxpcommand", onPanelCommand);
  setPanelVisible(true);
  setListeners(
    (event) => panel.notify("documentChanged", event),
    (done, total) => panel.notify("batchProgress", done, total),
  );

  let disposed = false;
  function dispose() {
    if (disposed) return;
    disposed = true;
    window.removeEventListener("unload", dispose);
    document.removeEventListener("uxpcommand", onPanelCommand);
    setListeners(null, null);
    setPanelVisible(false);
    disposeNotifications();
    panel.dispose();
  }

  window.addEventListener("unload", dispose);
  uxp.entrypoints.setup({
    plugin: { create() {}, destroy: dispose },
  });
}
