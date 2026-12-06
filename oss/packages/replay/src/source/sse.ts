import { ReplayAccessError } from "../errors.js";

export interface SseFrame {
  event: string;
  data: string;
}

/** `undefined` for text that isn't JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The collector sends a heartbeat every 15 s, so this much silence means a dead connection. */
export const STALL_MS = 45_000;

/**
 * Read an SSE response, yielding the frames completed by each network chunk
 * together. Uses `fetch` rather than `EventSource` so a caller can send headers
 * and see the HTTP status. Returns when the stream ends or `signal` aborts, and
 * throws when the connection breaks or goes silent. Leaving the loop closes it.
 */
export async function* readSse(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<SseFrame[]> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const close = (): void => void reader.cancel().catch(() => {});
  let stalled = false;
  let buffer = "";
  let event = "message";
  let data: string[] = [];

  signal?.addEventListener("abort", close, { once: true });
  if (signal?.aborted) close();
  try {
    for (;;) {
      const timer = setTimeout(() => {
        stalled = true;
        close();
      }, STALL_MS);
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } finally {
        clearTimeout(timer);
      }
      if (signal?.aborted) return;
      if (stalled)
        throw new ReplayAccessError("network", { message: "live connection went silent" });
      if (chunk.done) return;

      const frames: SseFrame[] = [];
      buffer += decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (line === "") {
          if (data.length > 0) frames.push({ event, data: data.join("\n") });
          event = "message";
          data = [];
        } else if (line.startsWith("event:")) {
          event = line.slice(6).trim();
        } else if (line.startsWith("data:")) {
          data.push(line.slice(5).replace(/^ /, ""));
        }
        // Anything else is a comment (the heartbeat) or a field we don't use.
      }
      if (frames.length > 0) yield frames;
    }
  } finally {
    signal?.removeEventListener("abort", close);
    close();
  }
}
