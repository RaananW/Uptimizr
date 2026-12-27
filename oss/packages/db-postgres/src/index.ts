/**
 * `@uptimizr/db-postgres` — the optional single-tenant PostgreSQL store
 * (ADR 0020, #84).
 *
 * Composes the dialect-agnostic query layer and engine-neutral mappers from
 * `@uptimizr/db` with a pooled `pg` client, forward-only migrations, and
 * metadata helpers, so a self-hosted collector can swap DuckDB for Postgres via
 * `COLLECTOR_STORE=postgres` without any change to routes, schema contracts, or
 * the dashboard. Single-tenant only — no `org_id`, no tenant isolation.
 *
 * Server/Node only — no DOM imports.
 */

export { createPostgresClient, assertSafeIdentifier } from "./client.js";
export type { PostgresClient, PostgresExecutor, PostgresRow } from "./client.js";

export {
  POSTGRES_MIGRATIONS,
  migratePostgres,
  type MigratePostgresOptions,
  type PostgresMigration,
} from "./migrations.js";

export { runPostgresQuery } from "./queries.js";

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
// Conditional subscriptions (#311, ADR 0051 §6).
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
