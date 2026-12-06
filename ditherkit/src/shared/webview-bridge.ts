// UXP postMessage carries JSON. The bridge has one client, an explicit method list,
// and one-way host notifications. A session changes whenever the guest reconnects.

import type { DitherkitAPI } from "../../webview-ui/src/api-types";

const CHANNEL = "ditherkit/1";
const MAX_PENDING = 16;
const READ_MS = 15_000;
const INTERACTIVE_MS = 120_000;
export const STARTUP_MS = 10_000;

export const bridgeMethods = {
  getStatus: "read",
  fixIssue: "write",
  loadSource: "read",
  renderPreview: "read",
  resetPreviewCache: "read",
  renderTiles: "read",
  applyDither: "write",
  ditherSelected: "write",
  stopBatch: "read",
  importPaletteFile: "picker",
  importPaletteFromImage: "picker",
  exportPaletteFile: "write",
  exportPresetsFile: "write",
  importPresetsFile: "picker",
  getSwatchColors: "read",
  loadPrefs: "read",
  savePrefs: "read",
  getColorScheme: "read",
} as const satisfies Record<keyof DitherkitAPI, "read" | "write" | "picker">;

export type BridgeMethod = keyof typeof bridgeMethods;
type Handlers = Record<string, (...args: never[]) => unknown>;

type Ticket = { session: string; id: number };
type Outcome = { ok: true; value?: unknown } | { ok: false; message: string };
type Packet =
  | { kind: "hello"; guest: string }
  | { kind: "offer" | "confirm" | "ready"; guest: string; session: string }
  | ({ kind: "request"; method: BridgeMethod; args: unknown[] } & Ticket)
  | ({ kind: "check"; previous: number } & Ticket)
  | ({ kind: "ack"; receipt: Ticket } & Pick<Ticket, "session">)
  | ({ kind: "reply"; outcome: Outcome; receipt?: Ticket } & Ticket)
  | { kind: "event"; session: string; name: string; args: unknown[] };

export interface MessageWindow {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

export interface BridgeEndpoint {
  window: MessageWindow;
  source: object;
  acceptsOrigin(origin: string): boolean;
  postMessage(data: object): void;
}

export function acceptsWebviewOrigin(url: string, origin: string): boolean {
  if (origin === url) return true;
  // Local documents can have an opaque origin. The caller also checks the
  // specific WebView element, which has a localOnly bridge in production.
  if (url.startsWith("plugin:/")) return origin === "null";
  return origin === new URL(url).origin;
}

function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isToken(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 100;
}

function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isTicket(value: unknown): value is Ticket {
  return isRecord(value) && isToken(value.session) && isId(value.id);
}

function readPacket(data: unknown): Packet | undefined {
  if (!isRecord(data) || data.channel !== CHANNEL) return;
  if (data.kind === "hello" && isToken(data.guest)) return data as Packet;
  if (!isToken(data.session)) return;
  switch (data.kind) {
    case "offer":
    case "confirm":
    case "ready":
      if (isToken(data.guest)) return data as Packet;
      break;
    case "request":
      if (isId(data.id) && typeof data.method === "string" &&
          hasOwn(bridgeMethods, data.method) && Array.isArray(data.args)) return data as Packet;
      break;
    case "check":
      if (isId(data.id) && isId(data.previous) && data.previous < data.id) return data as Packet;
      break;
    case "ack":
      if (isTicket(data.receipt)) return data as Packet;
      break;
    case "reply":
      if (isId(data.id) && isRecord(data.outcome) &&
          (data.outcome.ok === true || (data.outcome.ok === false && typeof data.outcome.message === "string")) &&
          (data.receipt === undefined || isTicket(data.receipt))) return data as Packet;
      break;
    case "event":
      if (typeof data.name === "string" && Array.isArray(data.args)) return data as Packet;
      break;
  }
}

function listen(initialEndpoint: BridgeEndpoint, receive: (packet: Packet) => void) {
  let endpoint: BridgeEndpoint | undefined = initialEndpoint;
  const onMessage = (event: MessageEvent) => {
    if (!endpoint || (event.source as unknown) !== endpoint.source || !endpoint.acceptsOrigin(event.origin)) return;
    const packet = readPacket(event.data);
    if (packet) receive(packet);
  };
  initialEndpoint.window.addEventListener("message", onMessage);
  return {
    send(packet: Packet): boolean {
      if (!endpoint) return false;
      try {
        endpoint.postMessage({ ...packet, channel: CHANNEL });
        return true;
      } catch {
        return false;
      }
    },
    dispose() {
      endpoint?.window.removeEventListener("message", onMessage);
      endpoint = undefined;
    },
  };
}

function token(): string {
  // Session correlation only. Adobe's event source and origin authenticate the peer.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

const WRITE_RUNNING = "A previous operation is still running in Photoshop. Wait before trying again.";
const WRITE_RECONCILED = "The previous operation finished. Check your document or exported file before trying again.";
const WRITE_UNKNOWN = "Photoshop did not confirm the operation. Check your document or exported file before trying again.";
const READ_TIMEOUT = "Photoshop did not respond in time. Try again.";
const BUSY = "Ditherkit is waiting for Photoshop. Try again shortly.";

function errorMessage(error: unknown): string {
  if (typeof error === "string" && error) return error;
  if (isRecord(error) && typeof error.message === "string" && error.message) return error.message;
  return "Photoshop could not complete the request.";
}

// Keep this for the host's lifetime, including across WebView retry and reload.
// An acknowledgement is required before a different write can run.
export function createHostRequests(handlers: Handlers) {
  let write: { ticket: Ticket; complete: boolean } | undefined;
  let pending = 0;
  let picking = false;

  return {
    acknowledge(receipt: Ticket) {
      if (write?.complete && write.ticket.session === receipt.session && write.ticket.id === receipt.id) {
        write = undefined;
      }
    },
    async run(
      request: Extract<Packet, { kind: "request" | "check" }>,
      reply: (outcome: Outcome, receipt?: Ticket) => void,
    ) {
      const isWrite = request.kind === "request" && bridgeMethods[request.method] === "write";
      if (request.kind === "check" || isWrite) {
        if (write) {
          reply(
            { ok: false, message: write.complete ? WRITE_RECONCILED : WRITE_RUNNING },
            write.complete ? write.ticket : undefined,
          );
          return;
        }
        if (request.kind === "check") {
          reply({ ok: true });
          return;
        }
      }
      if (request.kind !== "request") return;

      const handler = hasOwn(handlers, request.method) ? handlers[request.method] : undefined;
      if (!handler || pending >= MAX_PENDING) {
        reply({ ok: false, message: handler ? BUSY : "This Photoshop request is unavailable." });
        return;
      }

      const isPicker = bridgeMethods[request.method] === "picker";
      if (isPicker && picking) {
        reply({ ok: false, message: "A file picker is already open in Photoshop." });
        return;
      }
      const ticket = isWrite ? { session: request.session, id: request.id } : undefined;
      if (ticket) write = { ticket, complete: false };
      if (isPicker) picking = true;
      pending++;
      let outcome: Outcome;
      try {
        outcome = { ok: true, value: await handler(...(request.args as never[])) };
      } catch (error) {
        outcome = { ok: false, message: errorMessage(error) };
      } finally {
        if (isPicker) picking = false;
        pending--;
      }
      if (write && ticket) write.complete = true;
      reply(outcome, ticket);
    },
  };
}

export function connectHost(
  endpoint: BridgeEndpoint,
  requests: ReturnType<typeof createHostRequests>,
  onReady: () => void,
) {
  type Connection = { guest: string; session: string; writeFloor: number; prefsFloor: number; ready: boolean };
  let offered: Connection | undefined;
  let active: Connection | undefined;

  const transport = listen(endpoint, (packet) => {
    if (packet.kind === "hello") {
      const connection = active?.guest === packet.guest ? active : offered;
      offered = connection?.guest === packet.guest
        ? connection
        : { guest: packet.guest, session: token(), writeFloor: 0, prefsFloor: 0, ready: false };
      transport.send({ kind: "offer", guest: offered.guest, session: offered.session });
      return;
    }

    if (packet.kind === "confirm" && offered?.session === packet.session && offered.guest === packet.guest) {
      const connection = active = offered;
      if (transport.send({ kind: "ready", guest: connection.guest, session: connection.session }) && !connection.ready) {
        connection.ready = true;
        onReady();
      }
      return;
    }

    if (!active || !("session" in packet) || packet.session !== active.session) return;
    if (packet.kind === "ack") {
      requests.acknowledge(packet.receipt);
      return;
    }
    if (packet.kind !== "request" && packet.kind !== "check") return;

    // A check fences off a write that may still be in transit. Replays of an
    // accepted or fenced write can never execute, even after acknowledgement.
    if (packet.kind === "check") {
      active.writeFloor = Math.max(active.writeFloor, packet.previous);
    } else if (bridgeMethods[packet.method] === "write") {
      if (packet.id <= active.writeFloor) return;
      active.writeFloor = packet.id;
    }
    if (packet.kind === "request" && packet.method === "savePrefs") {
      if (packet.id <= active.prefsFloor) return;
      active.prefsFloor = packet.id;
    }
    const { id, session } = packet;
    void requests.run(packet, (outcome, receipt) => {
      if (active?.session === session) transport.send({ kind: "reply", session, id, outcome, receipt });
    });
  });

  return {
    get session() { return active?.session; },
    notify(name: string, ...args: unknown[]) {
      if (active) transport.send({ kind: "event", session: active.session, name, args });
    },
    reset() {
      active = offered = undefined;
    },
    dispose() {
      active = offered = undefined;
      transport.dispose();
    },
  };
}

type Pending = {
  timer: ReturnType<typeof setTimeout>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
};

export function connectGuest(
  endpoint: BridgeEndpoint,
  options: {
    onReady(): void;
    onTimeout(): void;
    onEvent(name: string, args: unknown[]): void;
    startupMs?: number;
    retryMs?: number;
    requestMs?: number;
  },
) {
  const guest = token();
  let offered: string | undefined;
  let active: string | undefined;
  let nextId = 0;
  let unresolvedWrite: number | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let startup: ReturnType<typeof setTimeout>;
  const pending = new Map<number, Pending>();

  const transport = listen(endpoint, (packet) => {
    if (packet.kind === "offer" && packet.guest === guest && !active) {
      offered = packet.session;
      transport.send({ kind: "confirm", guest, session: offered });
      return;
    }
    if (packet.kind === "ready" && packet.guest === guest && !active && packet.session === offered) {
      active = packet.session;
      clearTimeout(timer);
      clearTimeout(startup);
      options.onReady();
      return;
    }
    if (!active || !("session" in packet) || packet.session !== active) return;
    if (packet.kind === "event") {
      options.onEvent(packet.name, packet.args);
      return;
    }
    if (packet.kind !== "reply") return;

    const entry = pending.get(packet.id);
    // A timed-out write stays unacknowledged. The next write attempt reports its outcome
    // through the reconciliation check before it can start a fresh mutation.
    if (!entry) return;
    if (packet.receipt) transport.send({ kind: "ack", session: active, receipt: packet.receipt });
    if (packet.id === unresolvedWrite) unresolvedWrite = undefined;
    clearTimeout(entry.timer);
    pending.delete(packet.id);
    if (packet.outcome.ok) entry.resolve(packet.outcome.value);
    else entry.reject(new Error(packet.outcome.message));
  });

  function dispose() {
    clearTimeout(timer);
    clearTimeout(startup);
    active = offered = undefined;
    unresolvedWrite = undefined;
    transport.dispose();
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error("Ditherkit disconnected from Photoshop."));
    }
    pending.clear();
  }

  function hello() {
    transport.send({ kind: "hello", guest });
    if (!active) timer = setTimeout(hello, options.retryMs ?? 300);
  }
  startup = setTimeout(() => {
    dispose();
    options.onTimeout();
  }, options.startupMs ?? STARTUP_MS);
  // Defer until both the window listener and the caller's connection handle exist.
  timer = setTimeout(hello, 0);

  function invoke(request: Extract<Packet, { kind: "request" | "check" }>, timeout: number, isWrite: boolean) {
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(request.id);
        reject(new Error(isWrite ? WRITE_UNKNOWN : READ_TIMEOUT));
      }, timeout);
      pending.set(request.id, { resolve, reject, timer });
      // A send failure can be ambiguous on a native transport, just like a lost reply.
      if (!transport.send(request)) {
        clearTimeout(timer);
        pending.delete(request.id);
        reject(new Error(isWrite ? WRITE_UNKNOWN : "Ditherkit could not contact Photoshop. Try again."));
      }
    });
  }

  async function request(method: BridgeMethod, args: unknown[]) {
    if (!active) throw new Error("Ditherkit is disconnected from Photoshop.");
    if (pending.size >= MAX_PENDING) throw new Error(BUSY);
    const id = ++nextId;
    const kind = bridgeMethods[method];
    if (kind === "write" && unresolvedWrite !== undefined) {
      const previous = unresolvedWrite;
      if (pending.has(previous)) throw new Error(WRITE_RUNNING);
      try {
        await invoke({ kind: "check", session: active, id, previous }, options.requestMs ?? READ_MS, false);
      } catch (error) {
        if (errorMessage(error) === WRITE_RECONCILED && unresolvedWrite === previous) unresolvedWrite = undefined;
        throw error;
      }
      if (unresolvedWrite === previous) unresolvedWrite = undefined;
      throw new Error("Photoshop did not receive the previous operation. Try again.");
    }
    if (kind === "write") unresolvedWrite = id;
    return invoke(
      { kind: "request", session: active, id, method, args },
      options.requestMs ?? (kind === "read" ? READ_MS : INTERACTIVE_MS),
      kind === "write",
    );
  }

  return { request, dispose };
}
