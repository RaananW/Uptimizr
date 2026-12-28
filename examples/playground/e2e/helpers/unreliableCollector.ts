import {
  createServer,
  request as forward,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";

import { COLLECTOR_PORT } from "../constants.js";

/** One batch that reached this server, whatever became of it. */
export interface SeenBatch {
  batchId: string;
  events: number;
  /** Whether it was passed on, so that the collector stored it. */
  stored: boolean;
}

/**
 * The e2e collector behind a server that can fail on demand. It is a real server on a
 * real port, not `page.route()`, because interception ends with the page, and what the
 * browser does with a request after that is what the delivery specs are about.
 */
export async function startUnreliableCollector() {
  const batches: SeenBatch[] = [];
  let respond: "normally" | "with 503" | "never" = "normally";
  let unanswered = 0;
  const hanging = new Set<Socket>();
  let loseNextAnswer = false;
  let heldPreflights: Array<() => void> | undefined;
  let onHeld = (): void => {};

  const cors = (req: IncomingMessage) => ({
    "access-control-allow-origin": req.headers.origin ?? "*",
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "content-type",
    "access-control-max-age": "0", // so that every request has a preflight to hold
  });

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (respond === "never") {
      const { socket } = req;
      hanging.add(socket);
      socket.once("close", () => hanging.delete(socket));
      req.resume();
      unanswered += 1;
      return;
    }
    if (req.method === "OPTIONS") {
      if (heldPreflights) {
        await new Promise<void>((release) => {
          heldPreflights!.push(release);
          onHeld();
        });
      }
      res.writeHead(204, cors(req)).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    if (!req.url?.endsWith("/collect")) {
      return; // `/never`: takes the body and does not answer
    }
    const batch = JSON.parse(body.toString()) as {
      events: unknown[];
      meta?: { batchId?: string };
    };
    const seen = {
      batchId: String(batch.meta?.batchId),
      events: batch.events.length,
      stored: respond === "normally",
    };
    batches.push(seen);
    if (!seen.stored) {
      res.writeHead(503, cors(req)).end();
      return;
    }
    const answerLost = loseNextAnswer;
    loseNextAnswer = false;
    const upstream = forward(
      { port: COLLECTOR_PORT, path: req.url, method: "POST", headers: req.headers },
      (answer) => {
        if (answerLost) {
          answer.resume();
          req.socket.destroy();
          onLost();
          return;
        }
        res.writeHead(answer.statusCode ?? 500, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", () => res.writeHead(502, cors(req)).end());
    upstream.end(body);
  };
  let onLost = (): void => {};

  const server = createServer((req, res) => void handle(req, res).catch(() => res.destroy()));
  const listen = (port: number) =>
    new Promise<void>((resolve) => server.listen(port, "localhost", resolve));
  await listen(0);
  const { port } = server.address() as AddressInfo;

  const unreachable = () =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });

  return {
    url: `http://localhost:${port}`,
    batches,
    /** Refuse connections, as a stopped collector does. */
    unreachable,
    /** Listen again and answer 503, as a collector does without its store. */
    async unavailable() {
      respond = "with 503";
      await listen(port);
    },
    /** Accept connections and requests, preflights too, and never answer. */
    hang() {
      respond = "never";
    },
    /** Requests that got no answer since {@link hang}. */
    unanswered: () => unanswered,
    /** Connections still open with an unanswered request on them. */
    hangingConnections: () => hanging.size,
    /** Answer new requests normally again. */
    recover() {
      respond = "normally";
    },
    /** The next batch is stored, but its answer never arrives. Resolves when that happened. */
    loseAnswer() {
      const lost = new Promise<void>((resolve) => (onLost = resolve));
      loseNextAnswer = true;
      return lost;
    },
    /** Hold back CORS preflights, so that no body is sent yet. Resolves with the first. */
    holdPreflights() {
      heldPreflights = [];
      return new Promise<void>((resolve) => (onHeld = resolve));
    },
    releasePreflights() {
      for (const release of heldPreflights?.splice(0) ?? []) release();
      heldPreflights = undefined;
    },
    async close() {
      if (server.listening) await unreachable();
    },
  };
}
