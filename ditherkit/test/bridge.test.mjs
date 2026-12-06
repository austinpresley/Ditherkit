import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptsWebviewOrigin,
  connectGuest,
  connectHost,
  createHostRequests,
} from "../src/shared/webview-bridge.ts";

const guestUrl = "plugin:/webview-ui/main.html";
const pluginId = "com.andrei.ditherkit";

class FakeWindow {
  listeners = new Set();

  addEventListener(type, listener) {
    assert.equal(type, "message");
    this.listeners.add(listener);
  }

  removeEventListener(type, listener) {
    assert.equal(type, "message");
    assert.ok(this.listeners.delete(listener));
  }

  receive(data, origin, source) {
    const event = { data: JSON.parse(JSON.stringify(data)), origin, source };
    for (const listener of this.listeners) listener(event);
  }
}

function pair(context, requests) {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const hostWindow = new FakeWindow();
  const guestWindow = new FakeWindow();
  const webview = {};
  const uxpHost = {};
  const guestPackets = [];
  const hostPackets = [];
  const events = [];
  let dropHost = () => false;
  let dropGuest = () => false;
  let guestReady = 0;
  let hostReady = 0;
  let timedOut = 0;

  const host = connectHost({
    window: hostWindow,
    source: webview,
    acceptsOrigin: (origin) => acceptsWebviewOrigin(guestUrl, origin),
    postMessage(data) {
      hostPackets.push(data);
      if (!dropHost(data)) guestWindow.receive(data, pluginId, uxpHost);
    },
  }, requests, () => hostReady++);
  const connect = () => connectGuest({
    window: guestWindow,
    source: uxpHost,
    acceptsOrigin: (origin) => origin === pluginId,
    postMessage(data) {
      guestPackets.push(data);
      if (!dropGuest(data)) hostWindow.receive(data, guestUrl, webview);
    },
  }, {
    onReady: () => guestReady++,
    onTimeout: () => timedOut++,
    onEvent: (...args) => events.push(args),
    startupMs: 50,
    retryMs: 10,
    requestMs: 20,
  });

  const guest = connect();
  context.after(() => {
    guest.dispose();
    host.dispose();
  });

  return {
    host, guest, connect, hostWindow, guestWindow, webview, uxpHost,
    guestPackets, hostPackets, events,
    tick: (ms) => context.mock.timers.tick(ms),
    setDropHost: (predicate) => { dropHost = predicate; },
    setDropGuest: (predicate) => { dropGuest = predicate; },
    ready: () => ({ guestReady, hostReady, timedOut }),
  };
}

test("accepts the configured local document and either documented dev URL form", () => {
  assert.equal(acceptsWebviewOrigin(guestUrl, guestUrl), true);
  assert.equal(acceptsWebviewOrigin(guestUrl, "null"), true);
  assert.equal(acceptsWebviewOrigin(guestUrl, "plugin:/other.html"), false);
  assert.equal(acceptsWebviewOrigin(guestUrl, "https://example.com"), false);
  const dev = "http://localhost:8082/?page=main";
  assert.equal(acceptsWebviewOrigin(dev, dev), true);
  assert.equal(acceptsWebviewOrigin(dev, "http://localhost:8082"), true);
  assert.equal(acceptsWebviewOrigin(dev, "http://localhost:8083"), false);
  assert.equal(acceptsWebviewOrigin(dev, "http://localhost:8082.example.com"), false);
  assert.equal(acceptsWebviewOrigin(dev, "null"), false);
});

test("retries a dropped ready message, then delivers requests and notifications once", async (context) => {
  const link = pair(context, createHostRequests({ getStatus: (source) => ({ source }) }));
  link.setDropHost((data) => data.kind === "ready");
  await assert.rejects(link.guest.request("getStatus", ["layer"]), /disconnected/);
  link.tick(1);
  assert.deepEqual(link.ready(), { guestReady: 0, hostReady: 1, timedOut: 0 });

  link.setDropHost(() => false);
  link.tick(10);
  assert.deepEqual(link.ready(), { guestReady: 1, hostReady: 1, timedOut: 0 });
  assert.deepEqual(await link.guest.request("getStatus", ["layer"]), { source: "layer" });
  link.host.notify("documentChanged", "select");
  assert.deepEqual(link.events, [["documentChanged", ["select"]]]);
  link.tick(100);
  assert.deepEqual(link.ready(), { guestReady: 1, hostReady: 1, timedOut: 0 });
});

test("filters the native source and origin on both windows", async (context) => {
  const link = pair(context, createHostRequests({ getStatus: () => "Photoshop" }));
  link.setDropGuest(() => true);
  link.tick(1);
  const hello = link.guestPackets[0];
  link.hostWindow.receive(hello, guestUrl, {});
  link.hostWindow.receive(hello, "https://example.com", link.webview);
  assert.equal(link.hostPackets.length, 0);
  link.setDropGuest(() => false);
  link.tick(10);
  assert.equal(await link.guest.request("getStatus", []), "Photoshop");

  const event = { channel: "ditherkit/1", kind: "event", session: link.host.session, name: "documentChanged", args: [] };
  link.guestWindow.receive(event, pluginId, {});
  link.guestWindow.receive(event, "com.other.plugin", link.uxpHost);
  assert.deepEqual(link.events, []);

  const request = link.guestPackets.find((packet) => packet.kind === "request");
  link.hostWindow.receive({ ...request, method: "constructor" }, guestUrl, link.webview);
  assert.equal(link.hostPackets.filter((packet) => packet.kind === "reply").length, 1);
});

test("startup expires and releases its listener, then a new guest can connect", (context) => {
  const link = pair(context, createHostRequests({}));
  link.setDropGuest(() => true);
  link.tick(50);
  assert.deepEqual(link.ready(), { guestReady: 0, hostReady: 0, timedOut: 1 });
  assert.equal(link.guestWindow.listeners.size, 0);
  const attempts = link.guestPackets.length;
  link.tick(100);
  assert.equal(link.guestPackets.length, attempts);

  link.setDropGuest(() => false);
  const guest = link.connect();
  context.after(guest.dispose);
  link.tick(1);
  assert.deepEqual(link.ready(), { guestReady: 1, hostReady: 1, timedOut: 1 });
});

test("bounds requests, surfaces host errors, and discards late replies after disposal", async (context) => {
  const delayed = Promise.withResolvers();
  const link = pair(context, createHostRequests({
    getStatus: () => { throw new Error("Open a document first."); },
    renderPreview: () => delayed.promise,
  }));
  link.tick(1);
  await assert.rejects(link.guest.request("getStatus", []), /Open a document first\./);
  link.setDropHost((data) => data.kind === "reply");
  const dropped = assert.rejects(link.guest.request("getStatus", []), /did not respond in time/);
  link.tick(20);
  await dropped;
  link.setDropHost(() => false);

  const pending = assert.rejects(link.guest.request("renderPreview", []), /disconnected from Photoshop/);
  link.guest.dispose();
  link.host.dispose();
  await pending;
  assert.equal(link.guestWindow.listeners.size, 0);
  assert.equal(link.hostWindow.listeners.size, 0);
  const sent = link.hostPackets.length;
  delayed.resolve({ url: "large preview" });
  await delayed.promise;
  assert.equal(link.hostPackets.length, sent);
});

test("reconciles a lost write reply without rerunning the mutation", async (context) => {
  let applies = 0;
  const link = pair(context, createHostRequests({ applyDither: () => ++applies }));
  link.tick(1);
  link.setDropHost((packet) => packet.kind === "reply" && packet.outcome.ok);
  const lost = assert.rejects(link.guest.request("applyDither", []), /did not confirm/);
  await Promise.resolve();
  link.tick(20);
  await lost;
  assert.equal(applies, 1);

  await assert.rejects(link.guest.request("applyDither", []), /previous operation finished/);
  assert.equal(applies, 1);
  link.setDropHost(() => false);
  assert.equal(await link.guest.request("applyDither", []), 2);

  const original = link.guestPackets.find((packet) => packet.kind === "request");
  link.hostWindow.receive(original, guestUrl, link.webview);
  assert.equal(applies, 2);
});

test("a successful reply after timeout still requires visible reconciliation", async (context) => {
  let applies = 0;
  const link = pair(context, createHostRequests({ applyDither: () => ++applies }));
  link.tick(1);
  link.setDropHost((packet) => packet.kind === "reply");
  const timedOut = assert.rejects(link.guest.request("applyDither", []), /did not confirm/);
  await Promise.resolve();
  link.tick(20);
  await timedOut;
  const late = link.hostPackets.find((packet) => packet.kind === "reply");
  link.guestWindow.receive(late, pluginId, link.uxpHost);
  assert.equal(link.guestPackets.filter(({ kind }) => kind === "ack").length, 0);

  link.setDropHost(() => false);
  await assert.rejects(link.guest.request("applyDither", []), /previous operation finished/);
  assert.equal(applies, 1);
  assert.equal(await link.guest.request("applyDither", []), 2);
});

test("fences off a delayed write that arrives after reconciliation", async (context) => {
  let applies = 0;
  const link = pair(context, createHostRequests({ applyDither: () => ++applies }));
  link.tick(1);
  link.setDropGuest((packet) => packet.kind === "request");
  const lost = assert.rejects(link.guest.request("applyDither", []), /did not confirm/);
  link.tick(20);
  await lost;

  await assert.rejects(link.guest.request("applyDither", []), /did not receive the previous operation/);
  const original = link.guestPackets.find((packet) => packet.kind === "request");
  link.hostWindow.receive(original, guestUrl, link.webview);
  assert.equal(applies, 0);
  link.setDropGuest(() => false);
  assert.equal(await link.guest.request("applyDither", []), 1);
});

test("keeps an unresolved write across reload and ignores replies from the previous session", async (context) => {
  const pending = Promise.withResolvers();
  const status = Promise.withResolvers();
  let applies = 0;
  const link = pair(context, createHostRequests({
    applyDither: () => { applies++; return pending.promise; },
    getStatus: () => status.promise,
  }));
  link.tick(1);
  const previousSession = link.host.session;
  const interrupted = assert.rejects(link.guest.request("applyDither", []), /disconnected/);
  link.guest.dispose();
  link.host.reset();
  await interrupted;
  const guest = link.connect();
  context.after(guest.dispose);
  link.tick(1);
  assert.notEqual(link.host.session, previousSession);
  const fresh = guest.request("getStatus", []);
  link.guestWindow.receive({
    channel: "ditherkit/1", kind: "reply", session: previousSession, id: 1,
    outcome: { ok: true, value: "stale" },
  }, pluginId, link.uxpHost);
  status.resolve("current");
  assert.equal(await fresh, "current");

  await assert.rejects(guest.request("applyDither", []), /still running/);
  assert.equal(applies, 1);
  pending.resolve("done");
  await pending.promise;
  await assert.rejects(guest.request("applyDither", []), /previous operation finished/);
  assert.equal(applies, 1);
  assert.equal(await guest.request("applyDither", []), "done");
  assert.equal(applies, 2);
});

test("caps concurrent calls and retains only a write ID after its timeout", async (context) => {
  const call = Promise.withResolvers();
  let previews = 0;
  let applies = 0;
  const link = pair(context, createHostRequests({
    renderPreview: () => { previews++; return call.promise; },
    applyDither: () => { applies++; return call.promise; },
  }));
  link.tick(1);
  const dropped = Array.from({ length: 15 }, () =>
    assert.rejects(link.guest.request("renderPreview", []), /did not respond in time/),
  );
  const write = assert.rejects(link.guest.request("applyDither", []), /did not confirm/);
  await assert.rejects(link.guest.request("renderPreview", []), /waiting for Photoshop/);
  assert.equal(previews, 15);
  assert.equal(applies, 1);
  link.tick(20);
  await Promise.all([...dropped, write]);
  await assert.rejects(link.guest.request("applyDither", []), /still running/);
  assert.equal(applies, 1);

  call.resolve("done");
  await call.promise;
  await assert.rejects(link.guest.request("applyDither", []), /previous operation finished/);
  assert.equal(applies, 1);
  assert.equal(await link.guest.request("applyDither", []), "done");
  assert.equal(applies, 2);
});

test("a timed-out file picker cannot open a duplicate while it is still active", async (context) => {
  const picker = Promise.withResolvers();
  let opened = 0;
  const link = pair(context, createHostRequests({
    importPaletteFile: () => { opened++; return picker.promise; },
    importPaletteFromImage: () => { opened++; return picker.promise; },
  }));
  link.tick(1);
  const timedOut = assert.rejects(link.guest.request("importPaletteFromImage", []), /did not respond in time/);
  link.tick(20);
  await timedOut;
  await assert.rejects(link.guest.request("importPaletteFile", []), /file picker is already open/);
  assert.equal(opened, 1);

  picker.resolve(["#000000", "#ffffff"]);
  await picker.promise;
  assert.deepEqual(await link.guest.request("importPaletteFile", []), ["#000000", "#ffffff"]);
  assert.equal(opened, 2);
});
