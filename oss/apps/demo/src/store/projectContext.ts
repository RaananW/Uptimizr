import {
  buildCustomEventVocabulary,
  buildDistinctScenes,
  buildEventTypeCounts,
  buildListSessions,
  buildTopInputActions,
  buildTopMeshes,
  duckdbDialect,
  foldCustomEventVocabulary,
  type CustomEventVocabularySampleRow,
  type EventTypeCountRow,
  type InputActionCountRow,
  type MeshCountRow,
  type SceneRow,
} from "@uptimizr/db/query";
import { allMetrics } from "@uptimizr/metrics";
import { EVENT_TYPES, SCHEMA_VERSION } from "@uptimizr/schema";
import { DEMO_PROJECT_ID } from "./constants.js";
import type { WasmDb } from "./db.js";

/**
 * The project **context document**, `GET /api/v1/context` (ADR 0051 §5): what an
 * agent reads first, so the demo's assistant knows the real scene, mesh and event
 * names instead of guessing them.
 *
 * A mirror of the collector's `buildContext` (`collector-server/src/routes/context.ts`),
 * which is private to that app, over the same query builders. The windows, caps and
 * shape must match it; `projectContext.test.ts` checks the shape against the
 * collector's own response schema.
 */

/**
 * How long a built document is reused, as on the collector. The assistant depends on
 * it: a repeated read has to return the same document for its fetch to settle.
 */
const CACHE_TTL_MS = 30_000;

const DAY_MS = 24 * 60 * 60 * 1000;
/** The window the scenes, vocabulary and channels are computed over. */
const CONTEXT_WINDOW_MS = 28 * DAY_MS;

const MAX_SCENES = 40;
const MAX_REGIONS_PER_SCENE = 20;
const MAX_CUSTOM_EVENTS = 25;
const MAX_TOP_MESHES = 10;
/** Distinct meshes counted before `vocabulary.meshes.count` saturates. */
const MAX_COUNTED_MESHES = 200;
const MAX_INPUT_ACTIONS = 25;
const MAX_ANNOTATIONS = 10;
const MAX_GLOSSARY = 50;

/** The store reads the document is assembled from. */
export type ContextStore = Pick<
  WasmDb,
  "all" | "listSceneRepresentations" | "listSceneRegions" | "listGlossary" | "listAnnotations"
>;

/** Epoch ms of a naive-UTC `YYYY-MM-DD HH:MM:SS.mmm` timestamp, or `null`. */
function toEpochMs(value: string | null): number | null {
  if (value == null) return null;
  const parsed = Date.parse(`${value.replace(" ", "T")}Z`);
  return Number.isFinite(parsed) ? parsed : null;
}

type ProjectContext = Awaited<ReturnType<typeof buildProjectContext>>;

const cache = new WeakMap<ContextStore, { expiresAt: number; document: ProjectContext }>();

/** {@link buildProjectContext}, reusing a recent document of the same store. */
export async function readProjectContext(
  db: ContextStore,
  servesRoute: (path: string) => boolean,
  now: number = Date.now(),
): Promise<ProjectContext> {
  const cached = cache.get(db);
  if (cached && cached.expiresAt > now) return cached.document;
  const document = await buildProjectContext(db, servesRoute, now);
  cache.set(db, { expiresAt: now + CACHE_TTL_MS, document });
  return document;
}

/** Forget the store's document, for when its data has been cleared. */
export function forgetProjectContext(db: ContextStore): void {
  cache.delete(db);
}

/**
 * Build the document from the in-browser store.
 *
 * @param servesRoute Whether the demo answers a collector route, given in its
 *   `:param` form. Metrics it doesn't serve are left out of `metrics.available`.
 */
export async function buildProjectContext(
  db: ContextStore,
  servesRoute: (path: string) => boolean,
  now: number = Date.now(),
) {
  const pid = DEMO_PROJECT_ID;
  const window = { since: now - CONTEXT_WINDOW_MS, until: now };
  const recent = { since: now - DAY_MS, until: now };

  const [
    channelCounts,
    recentChannelCounts,
    recentSessions,
    sceneRows,
    representations,
    regionRows,
    customEventRows,
    meshRows,
    inputActionRows,
    glossary,
    annotations,
  ] = await Promise.all([
    db.all<EventTypeCountRow>(buildEventTypeCounts(pid, window, duckdbDialect)),
    db.all<EventTypeCountRow>(buildEventTypeCounts(pid, recent, duckdbDialect)),
    db.all<unknown>(buildListSessions(pid, { ...recent, limit: 1000 }, duckdbDialect)),
    db.all<SceneRow>(buildDistinctScenes(pid, { ...window, limit: MAX_SCENES }, duckdbDialect)),
    db.listSceneRepresentations(),
    db.listSceneRegions(),
    db.all<CustomEventVocabularySampleRow>(
      buildCustomEventVocabulary(pid, { ...window, limit: MAX_CUSTOM_EVENTS }, duckdbDialect),
    ),
    db.all<MeshCountRow>(
      buildTopMeshes(pid, { ...window, limit: MAX_COUNTED_MESHES }, duckdbDialect),
    ),
    db.all<InputActionCountRow>(
      buildTopInputActions(pid, { ...window, limit: MAX_INPUT_ACTIONS }, duckdbDialect),
    ),
    db.listGlossary(),
    db.listAnnotations(),
  ]);

  const countByType = new Map(channelCounts.map((row) => [row.event_type, row.count]));
  const channels: Record<string, { seen: boolean; events28d?: number }> = {};
  for (const type of EVENT_TYPES) {
    const events = countByType.get(type) ?? 0;
    channels[type] = events > 0 ? { seen: true, events28d: events } : { seen: false };
  }

  const labelByScene = new Map(representations.map((rep) => [rep.sceneId, rep.label]));
  const lastSeen = sceneRows.map((row) => toEpochMs(row.last_seen)).filter((ts) => ts != null);

  const served = allMetrics().filter(
    (metric) => metric.endpoint != null && servesRoute(metric.endpoint.path),
  );

  return {
    // The demo has no collector process, so there is no version to report.
    project: {
      id: pid,
      store: "duckdb",
      schemaVersion: SCHEMA_VERSION,
      collectorVersion: "unknown",
    },
    dataQuality: {
      lastEventAt: lastSeen.length > 0 ? Math.max(...lastSeen) : null,
      sessions24h: recentSessions.length,
      events24h: recentChannelCounts.reduce((total, row) => total + row.count, 0),
      // The demo always serves a session's events: they never leave the browser.
      retention: { rawSessions: true },
    },
    capture: { channels },
    scenes: sceneRows.map((row) => ({
      id: row.scene_id,
      label: labelByScene.get(row.scene_id) ?? null,
      regions: regionRows
        .filter((region) => region.sceneId === row.scene_id)
        .slice(0, MAX_REGIONS_PER_SCENE)
        .map((region) => ({ id: region.regionId, label: region.label })),
      proxy: labelByScene.has(row.scene_id),
      events28d: row.events,
    })),
    vocabulary: {
      customEvents: foldCustomEventVocabulary(customEventRows).map((row) => ({
        name: row.name,
        count28d: row.count,
        sessions28d: row.sessions,
        props: row.props,
      })),
      meshes: {
        count: meshRows.length,
        top: meshRows.slice(0, MAX_TOP_MESHES).map((row) => row.mesh),
      },
      inputActions: [...new Set(inputActionRows.map((row) => row.action))],
    },
    definitions: {
      funnels: [],
      segments: [],
      glossary: glossary.slice(0, MAX_GLOSSARY).map(({ term, meaning }) => ({ term, meaning })),
    },
    annotations: {
      recent: annotations.slice(0, MAX_ANNOTATIONS).map((row) => ({
        id: row.id,
        target: { kind: row.targetKind, id: row.targetId },
        text: row.text,
        at: Date.parse(row.createdAt),
      })),
    },
    metrics: {
      available: served.map((metric) => metric.id),
      // Every channel the metric reads was silent, so it is empty by configuration.
      disabledByCapture: served
        .filter(
          (metric) =>
            metric.sourceChannels.length > 0 &&
            !metric.sourceChannels.some((type) => channels[type]?.seen),
        )
        .map((metric) => metric.id),
    },
    window,
    generatedAt: now,
  };
}
