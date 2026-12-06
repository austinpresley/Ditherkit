import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("a successful Vite exit cannot pass off an old CCX as a fresh package", (t) => {
  const plugin = mkdtempSync(join(tmpdir(), "ditherkit-ccx-"));
  t.after(() => rmSync(plugin, { recursive: true, force: true }));

  const scripts = join(plugin, "scripts");
  const vite = join(plugin, "node_modules", "vite");
  const output = join(plugin, "ccx");
  mkdirSync(scripts);
  mkdirSync(join(vite, "bin"), { recursive: true });
  mkdirSync(output);

  const packager = join(scripts, "package-ccx.mjs");
  copyFileSync(new URL("../scripts/package-ccx.mjs", import.meta.url), packager);
  writeFileSync(join(vite, "package.json"), '{"name":"vite"}');
  writeFileSync(join(vite, "bin", "vite.js"), "process.exit(0);");
  const archive = join(output, "com.andrei.ditherkit_PS.ccx");
  writeFileSync(archive, "previous package");

  const result = spawnSync(process.execPath, [packager], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Ditherkit CCX packaging failed/);
  assert.equal(existsSync(archive), false);
});
