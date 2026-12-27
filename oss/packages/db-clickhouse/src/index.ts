/**
 * `@uptimizr/db-clickhouse` — the optional single-tenant ClickHouse store
 * (ADR 0020).
 *
 * Composes the dialect-agnostic query layer and engine-neutral mappers from
 * `@uptimizr/db` with a ClickHouse client, forward-only migrations, and metadata
 * helpers, so a self-hosted collector can swap DuckDB for ClickHouse via
 * `COLLECTOR_STORE=clickhouse` without any change to routes, schema contracts, or
 * the dashboard. Single-tenant only — no `org_id`, no tenant isolation.
 *
 * Server/Node only — no DOM imports.
 */

export { createClickhouseClient } from "./client.js";
export type { ClickhouseClient, ClickhouseRow } from "./client.js";

export { CLICKHOUSE_MIGRATIONS, migrateClickhouse } from "./migrations.js";

export { runClickhouseQuery } from "./queries.js";

export {
  insertEvents,
  getSessionEvents,
  streamSessionEvents,
  getSessionMeta,
  pruneEvents,
} from "./events.js";
export type { SessionMeta } from "./events.js";

export {
  createProject,
  getProject,
  createApiKey,
  resolveApiKey,
  listApiKeys,
  revokeApiKey,
  hashApiKey,
  apiKeyPrefix,
  generateApiKey,
} from "./projects.js";
export type { Project, ApiKeyRecord } from "./projects.js";

export { recordAudit, listAudit, pruneAudit } from "./audit.js";

export {
  upsertSceneProxy,
  getSceneRepresentation,
  listSceneRepresentations,
} from "./sceneRegistry.js";
export type {
  SceneRepresentation,
  SceneRepresentationKind,
  SceneRepresentationSummary,
} from "./sceneRegistry.js";

export { putSceneRegions, getSceneRegions, listSceneRegions } from "./sceneRegions.js";
export type { SceneRegionRecord, SceneRegionSummary } from "./sceneRegions.js";

// Project metadata: annotations, glossary, saved analyses (#310, ADR 0051 §5).
export {
  createAnnotation,
  listAnnotations,
  deleteAnnotation,
  putGlossaryEntry,
  listGlossary,
  deleteGlossaryEntry,
  createSavedAnalysis,
  listSavedAnalyses,
  deleteSavedAnalysis,
} from "./projectMetadata.js";
// Declarative panel specs (#315, ADR 0051 §7).
export { createPanelSpec, listPanelSpecs, updatePanelSpec, deletePanelSpec } from "./panelSpecs.js";
// Conditional subscriptions (#311, ADR 0051 §6 / sketch §F.1–F.2).
export {
  listSubscriptions,
  listEnabledSubscriptions,
  getSubscription,
  createSubscription,
  setSubscriptionEnabled,
  deleteSubscription,
  recordSubscriptionOutcome,
  getWebhookSecret,
  recordSubscriptionEvent,
  listSubscriptionEvents,
} from "./subscriptions.js";
