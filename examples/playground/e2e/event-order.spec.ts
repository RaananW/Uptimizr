import { expect, test } from "@playwright/test";

import type * as SdkCore from "@uptimizr/sdk-core";

import { COLLECTOR_URL, PROJECT_ID } from "./constants.js";
import { readSessionEvents, type CapturedEvent } from "./helpers/capture.js";

/**
 * Events of one millisecond come back in the order the page sent them, on every store
 * (ADR 0065). The clock of the page stands still, so that a whole session has one `ts`.
 */
test("a session of one millisecond keeps its order", async ({ page, request }) => {
  await page.goto("/package.json");
  const sent = await page.evaluate(
    async ([endpoint, projectId]) => {
      const now = Date.now();
      Date.now = () => now;
      const specifier = "/@id/@uptimizr/sdk-core";
      const { UptimizrClient } = (await import(specifier)) as typeof SdkCore;
      const client = new UptimizrClient({ projectId, endpoint, captureLifecycle: false });
      client.start();
      const { sessionId } = client;
      const names = ["session_start"];
      // Types and names that sort differently from the order they are sent in.
      for (let i = 0; i < 60; i++) {
        const name = `${String.fromCharCode(97 + ((i * 7) % 26))}${i}`;
        names.push(name);
        if (i % 3 === 0) client.emit({ type: "pointer_click", screen: [0, 0], hitMesh: name });
        else client.track(name);
        if (i === 20 || i === 40) await client.flush();
      }
      client.stop();
      return { sessionId, names: [...names, "session_end"] };
    },
    [COLLECTOR_URL, PROJECT_ID] as const,
  );

  const read = async () =>
    (await readSessionEvents(request, sent.sessionId)) as Array<
      CapturedEvent & { name?: string; hitMesh?: string }
    >;
  await expect.poll(async () => (await read()).length).toBe(sent.names.length);
  const events = await read();
  expect(new Set(events.map((e) => e.ts)).size).toBe(1);
  expect(events.map((e) => e.hitMesh ?? e.name ?? e.type)).toEqual(sent.names);
});
