import { spawnSync } from "node:child_process";
import { rmSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const plugin = new URL("../", import.meta.url);
const archive = new URL("ccx/com.andrei.ditherkit_PS.ccx", plugin);

// Bolt can report success without packaging. Check for a new archive.
rmSync(archive, { force: true });
const vite = new URL("./bin/vite.js", import.meta.resolve("vite/package.json"));
const result = spawnSync(process.execPath, [fileURLToPath(vite), "build"], {
  cwd: fileURLToPath(plugin),
  env: { ...process.env, MODE: "package", BOLT_ACTION: "" },
  stdio: "inherit",
});
if (result.error) throw result.error;
if (result.status !== 0 || !statSync(archive, { throwIfNoEntry: false })?.size) {
  rmSync(archive, { force: true });
  console.error("Ditherkit CCX packaging failed.");
  process.exitCode = result.status || 1;
}
