// @vitest-environment node

import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";

const retryTiming = { initialDelayMs: 200, maxDelayMs: 800 };
const waitOptions = { interval: 25, timeout: 5_000 };

let server: WebSocketServer | undefined;
let connection: { close(): void } | undefined;

async function startServer(port = 0) {
  const listener = new WebSocketServer({ host: "127.0.0.1", port });
  await once(listener, "listening");
  server = listener;
  return (listener.address() as AddressInfo).port;
}

async function stopServer() {
  if (!server) return;
  const listener = server;
  server = undefined;
  for (const peer of listener.clients) peer.terminate();
  await new Promise<void>((resolve) => listener.close(() => resolve()));
}

function respondOnConnect() {
  let connectionCount = 0;
  const subscriptions: URL[] = [];
  server!.on("connection", (peer, request) => {
    subscriptions.push(new URL(request.url!, "http://127.0.0.1"));
    peer.send(JSON.stringify({ type: "StasisStart", channel: { id: String(++connectionCount) } }));
  });
  return subscriptions;
}

async function connect(port: number, onEvent = vi.fn()) {
  vi.stubEnv("ARI_WS_URL", `ws://127.0.0.1:${port}/ari/events`);
  const { connectAriEvents } = await import("./ariClient");
  connection = connectAriEvents(onEvent, retryTiming);
  return onEvent;
}

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("ARI_USERNAME", "test-user");
  vi.stubEnv("ARI_PASSWORD", "test-password");
  vi.stubEnv("ARI_APP", "test-voice-agent");
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  connection?.close();
  connection = undefined;
  await stopServer();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("ARI event connection", () => {
  it("opens a new event subscription and uses the same handler after the server closes its socket", async () => {
    const port = await startServer();
    const subscriptions = respondOnConnect();
    const onEvent = await connect(port);
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1), waitOptions);

    for (const peer of server!.clients) peer.terminate();

    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(2), waitOptions);
    expect(onEvent.mock.calls).toEqual([
      [{ type: "StasisStart", channel: { id: "1" } }],
      [{ type: "StasisStart", channel: { id: "2" } }],
    ]);
    expect(server!.clients.size).toBe(1);
    expect(subscriptions).toHaveLength(2);
    for (const subscription of subscriptions) {
      expect(subscription.searchParams.get("app")).toBe("test-voice-agent");
      expect(subscription.searchParams.get("subscribeAll")).toBe("true");
    }
  });

  it("recovers from a refused initial connection with capped backoff and resets backoff on open", async () => {
    const port = await startServer();
    await stopServer();
    const onEvent = await connect(port);

    // Allow multiple refused connections before the server comes back.
    await vi.waitFor(() => expect(vi.mocked(console.warn).mock.calls.length).toBeGreaterThanOrEqual(4), waitOptions);
    const delays = vi.mocked(console.warn).mock.calls.map(([, delay]) => delay);
    expect(delays.slice(0, 4)).toEqual([200, 400, 800, 800]);
    expect(console.error).toHaveBeenCalled();
    expect(onEvent).not.toHaveBeenCalled();

    await startServer(port);
    respondOnConnect();
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1), waitOptions);
    const warningsBeforeClose = vi.mocked(console.warn).mock.calls.length;

    for (const peer of server!.clients) peer.terminate();

    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(2), waitOptions);
    expect(vi.mocked(console.warn).mock.calls[warningsBeforeClose]?.[1]).toBe(retryTiming.initialDelayMs);
  });

  it("cancels a pending reconnect when the subscription is closed by its owner", async () => {
    const port = await startServer();
    respondOnConnect();
    const onEvent = await connect(port);
    await vi.waitFor(() => expect(onEvent).toHaveBeenCalledTimes(1), waitOptions);

    for (const peer of server!.clients) peer.terminate();
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled(), waitOptions);
    connection!.close();

    await new Promise((resolve) => setTimeout(resolve, retryTiming.initialDelayMs * 2));
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(server!.clients.size).toBe(0);
  });
});
