import * as z from "zod";
import type { AnyEvent } from "@uptimizr/schema";
import { ReplayAccessError } from "../errors.js";
import { readSessionResponse } from "../fetchSession.js";
import { followSession, type Loaded } from "./follow.js";
import { createCollectorClient } from "./http.js";
import { parseJson, readSse } from "./sse.js";
import { collectorTail, transportTail } from "./tail.js";
import type { CollectorSourceOptions, ReplaySource } from "./types.js";

const presenceSchema = z.object({ sessions: z.array(z.object({ sessionId: z.string() })) });

/**
 * A {@link ReplaySource} over a collector: load a session, check whether it is
 * live, and follow it. It needs no 3D engine and no player.
 */
export function createCollectorSource(options: CollectorSourceOptions): ReplaySource {
  const { sessionId, transport } = options;
  const client = createCollectorClient(options);
  const openTail = transport ? transportTail(transport, sessionId) : collectorTail(client);
  let loaded: Loaded = { newest: -Infinity, ended: false };

  async function* backfill(): AsyncGenerator<AnyEvent> {
    let newest = -Infinity;
    let ended = false;
    const res = await client.events();
    for await (const event of readSessionResponse(res, options.onMalformedLine)) {
      newest = Math.max(newest, event.ts);
      ended ||= event.type === "session_end";
      yield event;
    }
    // Only a backfill read to the end counts: follow() fills in anything else.
    loaded = { newest, ended };
  }

  async function isLive(signal?: AbortSignal): Promise<boolean> {
    const res = await client.presence(signal);
    if (res.body) {
      // The collector sends a snapshot right away. Returning closes the stream.
      for await (const frames of readSse(res.body, signal)) {
        for (const frame of frames) {
          const snapshot =
            frame.event === "presence"
              ? presenceSchema.safeParse(parseJson(frame.data)).data
              : null;
          if (snapshot) return snapshot.sessions.some((s) => s.sessionId === sessionId);
        }
      }
    }
    throw new ReplayAccessError("network", { message: "live presence sent no snapshot" });
  }

  async function load(signal: AbortSignal): Promise<AnyEvent[]> {
    const events: AnyEvent[] = [];
    for await (const event of readSessionResponse(await client.events(signal))) events.push(event);
    return events;
  }

  return {
    backfill,
    isLive: () => isLive(),
    follow: (onEvents, followOptions) => {
      const { loadedUntil } = followOptions ?? {};
      const held = loadedUntil === undefined ? undefined : { newest: loadedUntil, ended: false };
      return followSession(
        { openTail, load, isLive, loaded: () => held ?? loaded },
        onEvents,
        followOptions,
      );
    },
  };
}
