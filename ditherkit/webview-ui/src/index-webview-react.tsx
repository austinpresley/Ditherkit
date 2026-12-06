import { createRoot } from "react-dom/client";
import { App } from "./main-webview";
import { initWebview } from "./webview-setup";

const root = createRoot(document.getElementById("app") as HTMLElement);

function showError(message: string, retry: boolean) {
  root.render(
    <div role="alert" style={{ padding: "12px" }}>
      <p>{message}</p>
      {retry && <button onClick={() => location.reload()}>Retry</button>}
    </div>,
  );
}

root.render(<p role="status" style={{ padding: "12px" }}>Connecting to Photoshop…</p>);
const bridge = initWebview({
  onReady() {
    if (bridge) root.render(<App api={bridge.api} />);
  },
  onTimeout() {
    showError("Ditherkit could not connect to Photoshop. Retry to reconnect.", true);
  },
});
if (!bridge) showError("Open Ditherkit in Photoshop to use this panel.", false);

window.addEventListener("pagehide", () => {
  root.unmount();
  bridge?.dispose();
}, { once: true });
