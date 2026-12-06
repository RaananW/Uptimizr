import { connect, type Socket } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { validatorCompiler } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AnyEvent } from "@uptimizr/schema";
import { loadConfig } from "../config.js";
import { createLiveBus } from "../liveBus.js";
import { mintSessionToken } from "../liveToken.js";
import { liveRoutes } from "../routes/live.js";
import { openSse, type SseStream } from "../sse.js";
import type { CollectorStore } from "../store.js";

const config = loadConfig({ VISITOR_HASH_SECRET: "test-secret" });
const CHUNK = "x".repeat(64 * 1024);

let app: FastifyInstance | undefined;
let client: Socket | undefined;
afterEach(async () => {
  client?.destroy();
  await app?.close();
});

/** Open one stream whose client doesn't read until `client.resume()`. */
async function stalled(): Promise<{ stream: SseStream; buffered: () => number }> {
  app = Fastify();
  const opened = new Promise<{ stream: SseStream; buffered: () => number }>((resolve) => {
    app!.get("/", (req, reply) => {
      resolve({ stream: openSse(req, reply, config), buffered: () => reply.raw.writableLength });
    });
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  const address = app.server.address();
  if (!address || typeof address === "string") throw new Error("no address");
  client = connect(address.port, "127.0.0.1");
  client.pause();
  client.write("GET / HTTP/1.1\r\nhost: x\r\n\r\n");
  return opened;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("openSse, for a client that stopped reading", () => {
  it("makes send() wait, then continues when the client reads again", async () => {
    const { stream, buffered } = await stalled();
    const total = 400;
    let sent = 0;
    const pump = (async () => {
      for (; sent < total; sent++) await stream.send(CHUNK, "event");
    })();

    let before = -1;
    while (before !== sent) {
      before = sent;
      await settle();
    }
    expect(sent).toBeLessThan(total);
    expect(buffered()).toBeLessThan(4 * CHUNK.length);

    client!.resume();
    await pump;
    expect(sent).toBe(total);
  });

  it("drops what post() and comment() can't deliver", async () => {
    const { stream, buffered } = await stalled();
    for (let i = 0; i < 400; i++) stream.post(CHUNK, "presence");
    await settle();
    for (let i = 0; i < 400; i++) {
      stream.post(CHUNK, "presence");
      stream.comment("ping");
    }
    expect(buffered()).toBeLessThan(8 * CHUNK.length);
  });

  it("still ends on time, and releases a waiting send()", async () => {
    const { stream } = await stalled();
    const closed = vi.fn();
    stream.onClose(closed);
    const pump = (async () => {
      for (let i = 0; i < 400; i++) await stream.send(CHUNK, "event");
    })();
    stream.endAt(Date.now() + 200);
    await pump;
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
  });
});

describe("the live tail of one session", () => {
  it("ends when the client was too slow to get every event", async () => {
    const raw = { ...config, enableRawSessionRetention: true };
    const bus = createLiveBus({ subscriberQueueLimit: 2 });
    app = Fastify();
    app.setValidatorCompiler(validatorCompiler);
    await app.register(liveRoutes, { store: {} as CollectorStore, config: raw, liveBus: bus });
    const url = await app.listen({ host: "127.0.0.1", port: 0 });
    const { token } = mintSessionToken("p", "s", raw.liveTokenSecret, 60_000);
    const follow = () =>
      fetch(`${url}/api/v1/live/sessions/s`, { headers: { authorization: `Bearer ${token}` } });
    const publish = (count: number) =>
      bus.publish(
        Array.from(
          { length: count },
          (_, ts) => ({ type: "session_start", projectId: "p", sessionId: "s", ts }) as AnyEvent,
        ),
      );

    const res = await follow();
    publish(20); // in one go, so the queue of two overflows
    expect(await res.text()).not.toContain('"ts":19');
    expect(bus.subscriberCount).toBe(0);
    bus.stop();
  });
});
