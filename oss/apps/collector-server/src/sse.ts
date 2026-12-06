import type { FastifyReply, FastifyRequest } from "fastify";
import type { CollectorConfig } from "./config.js";

/**
 * Bytes {@link SseStream.post} lets pile up for a client that stopped reading.
 * Node buffers what a socket won't take, without a limit of its own.
 */
const MAX_BUFFERED_BYTES = 256 * 1024;

/** The longest delay `setTimeout` supports. A longer one would fire at once. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** One open Server-Sent Events response. */
export interface SseStream {
  /**
   * Send a message and wait until the client has taken it. Await it in a loop
   * over a bounded queue, so that a slow client fills the queue and not memory.
   */
  send(data: string, event: string): Promise<void>;
  /** Send a message, or drop it when the client is too far behind. */
  post(data: string, event: string): void;
  /** A comment line, to keep the connection alive. Dropped like {@link post}. */
  comment(text: string): void;
  /** End the stream now. */
  end(): void;
  /** End the stream at `epochMs`. */
  endAt(epochMs: number): void;
  /** Run `cleanup` once, when the stream is over for any reason. */
  onClose(cleanup: () => void): void;
}

/**
 * The CORS plugin sets its headers through `reply.header`, which a hijacked
 * response never sends. Without this a cross-origin dashboard can't connect.
 */
function corsHeaders(request: FastifyRequest, config: CollectorConfig): Record<string, string> {
  const origin = request.headers.origin;
  if (typeof origin === "string" && config.corsOrigins.includes(origin)) {
    return { "access-control-allow-origin": origin, vary: "Origin" };
  }
  return {};
}

/** Open an SSE response on the raw socket (ADR 0032 §3). */
export function openSse(
  request: FastifyRequest,
  reply: FastifyReply,
  config: CollectorConfig,
): SseStream {
  const { raw } = reply;
  raw.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
    ...corsHeaders(request, config),
  });
  // Defeat proxy buffering and prompt the browser to open the stream.
  raw.write(": connected\n\n");
  reply.hijack();

  const isOver = (): boolean => raw.writableEnded || raw.destroyed;
  const frame = (data: string, event: string): string => `event: ${event}\ndata: ${data}\n\n`;
  const onClose = (cleanup: () => void): void => {
    // A client that left while the request was being checked closed it already.
    if (raw.destroyed) cleanup();
    else raw.once("close", cleanup);
  };
  const end = (): void => {
    // A client that stopped reading would never receive a regular end.
    if (raw.writableNeedDrain) raw.destroy();
    else raw.end();
  };
  const writeOrDrop = (text: string): void => {
    if (!isOver() && raw.writableLength < MAX_BUFFERED_BYTES) raw.write(text);
  };

  return {
    async send(data, event) {
      if (isOver() || raw.write(frame(data, event))) return;
      await new Promise<void>((resolve) => {
        const done = (): void => {
          raw.off("drain", done);
          raw.off("close", done);
          resolve();
        };
        raw.on("drain", done);
        raw.on("close", done);
      });
    },
    post: (data, event) => writeOrDrop(frame(data, event)),
    comment: (text) => writeOrDrop(`: ${text}\n\n`),
    end,
    endAt(epochMs) {
      const timer = setTimeout(end, Math.min(Math.max(0, epochMs - Date.now()), MAX_TIMEOUT_MS));
      onClose(() => clearTimeout(timer));
    },
    onClose,
  };
}
