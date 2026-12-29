import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Shared constants for the Playwright e2e harness: ports, the seeded project id,
 * and the API key. Imported by `playwright.config.ts` (to launch the servers with
 * matching env), the seed script (to provision the store), and the specs
 * (to query back).
 *
 * The harness runs against the **DuckDB single-file store** (ADR 0020) by default, or
 * the one `COLLECTOR_STORE` selects (`store.ts`), not the in-memory store, so the
 * dashboard's analytics aggregations (heatmaps, perf, top meshes, input-source
 * breakdown, …) have real data to render. The store is provisioned deterministically
 * by `e2e/seed.ts` before the collector boots.
 */
export const COLLECTOR_PORT = 4319;
export const PLAYGROUND_PORT = 5174;
export const DASHBOARD_PORT = 3210;
export const PROJECT_ID = "e2e-project";
export const API_KEY = "utk_e2e_key";

/**
 * Agent-scoped keys for the capability suite (#309, ADR 0051 §7), seeded
 * alongside {@link API_KEY} on the same project:
 *
 * - {@link QUERY_ONLY_API_KEY} holds `query` only — it reads aggregates but is
 *   refused the raw per-session stream even with retention on.
 * - {@link RAW_API_KEY} holds `query,query:raw` — the only key that may read raw
 *   per-session data, and only because the harness runs with
 *   `ENABLE_RAW_SESSION_RETENTION=1`.
 */
export const QUERY_ONLY_API_KEY = "utk_e2e_query_only";
export const QUERY_ONLY_KEY_ID = "e2e-key-query";
export const RAW_API_KEY = "utk_e2e_query_raw";
export const RAW_KEY_ID = "e2e-key-raw";
/**
 * A second, isolated project for the 3D-renderer spec (`lite-renderer.spec.ts`). It
 * seeds its own data and loads the dashboard with its own key, so the extra events
 * never shift the exact totals other specs assert on the main project, whichever
 * order the Playwright projects run in.
 */
export const RENDERER_PROJECT_ID = "e2e-renderer";
export const RENDERER_API_KEY = "utk_e2e_renderer";

/**
 * Another isolated project, for `delivery-retry.spec.ts`: it stores hundreds of
 * differently named clicks and custom events, which would push the few that other
 * specs seed off the dashboard's rankings. `failing-pick.spec.ts` uses it too, so that
 * its clicks without a mesh do not count as dead clicks in the main project.
 */
export const DELIVERY_PROJECT_ID = "e2e-delivery";
export const DELIVERY_API_KEY = "utk_e2e_delivery";

export const COLLECTOR_URL = `http://localhost:${COLLECTOR_PORT}`;
export const PLAYGROUND_URL = `http://localhost:${PLAYGROUND_PORT}`;
export const DASHBOARD_URL = `http://localhost:${DASHBOARD_PORT}`;

/**
 * Absolute path to the throwaway DuckDB file the e2e collector reads/writes.
 * It MUST be absolute: the seed runs with the playground package as its cwd while
 * the collector runs with its own package as cwd (both spawned via `pnpm
 * --filter`), so a relative path would resolve to two different files and the
 * collector would never see the seeded project/key. The seed recreates it fresh
 * on every run, so the suite is deterministic.
 */
export const DUCKDB_PATH = resolve(dirname(fileURLToPath(import.meta.url)), ".tmp/e2e.duckdb");

/**
 * Engines covered by the full capture → collector → replay round-trip. All three
 * are vanilla WebGL connectors that render into the shared canvas and expose scene
 * switching + replay, so the same spec body drives each via `?engine=<id>`. (r3f
 * and A-Frame own their DOM and have no scene switcher/replay, so they get
 * dedicated capture specs: `r3f.spec.ts` and `aframe.spec.ts`.)
 */
export const FULL_FLOW_ENGINES = ["babylon", "three", "playcanvas"] as const;

/**
 * Engines exercised by the exhaustive event-capture matrix. Babylon is the
 * reference connector (it also captures keyboard `input_action` and compile
 * stalls); three + playcanvas share the common WebGL capture surface. r3f and
 * A-Frame are covered by their dedicated specs (see above).
 */
export const CAPTURE_MATRIX_ENGINES = ["babylon", "three", "playcanvas"] as const;
