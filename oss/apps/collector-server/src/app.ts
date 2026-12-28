import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit, { normalizeIP } from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import type { CollectorConfig } from "./config.js";
import type { CollectorStore } from "./store.js";
import { withLookupCache } from "./lookupCache.js";
import { createLiveBus, type LiveBus } from "./liveBus.js";
import { attachApiKey, normalizeMcpBearer } from "./auth.js";
import { storeProjectMetadata, type ProjectMetadataProvider } from "./projectMetadata.js";
import { registerAuditHooks, startAuditRetention } from "./audit.js";
import { startEventRetention } from "./eventRetention.js";
import { buildDashboardCsp } from "./csp.js";
import { isInternalDispatch, newInternalDispatchToken } from "./internalDispatch.js";
import { collectRoutes } from "./routes/collect.js";
import { contextRoutes } from "./routes/context.js";
import { insightRoutes } from "./routes/insights.js";
import { liveRoutes } from "./routes/live.js";
import { mcpRoutes } from "./routes/mcp.js";
import { collectRouteSchemas, metaRoutes } from "./routes/meta.js";
import { metadataRoutes } from "./routes/metadata.js";
import { panelRoutes } from "./routes/panels.js";
import { narrativeRoutes } from "./routes/narrative.js";
import { queryRoutes } from "./routes/query.js";
import { queryDslRoutes } from "./routes/query-dsl.js";
import { subscriptionRoutes } from "./routes/subscriptions.js";
import { createSubscriptionScheduler } from "./subscriptions/scheduler.js";
import { createSubscriptionStream } from "./subscriptions/stream.js";
import { createConnectionLimiter } from "./connectionLimiter.js";

export interface BuildAppDeps {
  store: CollectorStore;
  config: CollectorConfig;
  /**
   * In-process live event bus (ADR 0032). Injectable for tests; a default
   * in-process bus is created from `config.liveWindowMs` when omitted.
   */
  liveBus?: LiveBus;
  /**
   * Outbound HTTP for subscription webhooks (#311). Injectable so a test can
   * assert the signed body without a real socket; defaults to global `fetch`.
   */
  fetchImpl?: typeof fetch;
  /** Pass `true` (or Fastify logger options) to enable request logging. */
  logger?: boolean;
  /**
   * Source of the glossary and recent annotations the project context document
   * reports (ADR 0051 §5). Defaults to reading them from `store` through the
   * metadata write path of #310 — see `projectMetadata.ts`. Injectable so a
   * test can supply its own without a store.
   */
  projectMetadata?: ProjectMetadataProvider;
}

/**
 * Strip the live-SSE `?token=` from a logged URL. The token is a short-lived
 * bearer credential; it must never land in access logs (or proxy logs).
 */
function redactToken(url: string): string {
  return url.replace(/([?&]token=)[^&]*/gi, "$1[redacted]");
}

/**
 * Request logger options that (a) never log the raw client IP / remote address
 * (privacy model — ADR 0003) and (b) redact the live-SSE token from URLs. Used
 * when `logger: true`; explicit logger options are passed through untouched.
 */
function loggerOptions(logger: boolean | undefined): boolean | Record<string, unknown> {
  if (logger !== true) return logger ?? false;
  return {
    serializers: {
      req(request: { method: string; url: string }) {
        return { method: request.method, url: redactToken(request.url) };
      },
    },
  };
}

/**
 * Build the collector Fastify instance. Pure factory — takes its dependencies so
 * it can be exercised with `app.inject()` and a fake store in tests, and so the
 * store/DB stays swappable.
 */
export async function buildApp(deps: BuildAppDeps): Promise<FastifyInstance> {
  const { config } = deps;
  const store = withLookupCache(deps.store);
  const liveBus = deps.liveBus ?? createLiveBus({ windowMs: config.liveWindowMs });
  const app = Fastify({
    logger: loggerOptions(deps.logger),
    // Honor `X-Forwarded-*` only when explicitly configured, so the visitor hash
    // and rate-limit bucket key on the real client IP behind a TLS proxy.
    trustProxy: config.trustProxy,
    // Cap request bodies; ingestion batches are small JSON documents.
    bodyLimit: config.bodyLimit,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // When serving the bundled static dashboard, apply a Content-Security-Policy
  // tuned for a Next.js static export: inline bootstrap scripts are pinned by
  // SHA-256 hash (a static export cannot mint per-request nonces), and the rest
  // is locked down. `COLLECTOR_CSP=off` reverts to no policy as an escape hatch.
  const contentSecurityPolicy =
    config.dashboardDir && config.cspMode === "strict"
      ? buildDashboardCsp(config.dashboardDir, config.corsOrigins)
      : false;
  // Per-process marker for the reads the hosted MCP transport dispatches to this
  // same app (#313). Minted only when that transport is on; see
  // `internalDispatch.ts` for why it exists and why it must be unguessable.
  const internalDispatchToken = config.mcpHttpEnabled ? newInternalDispatchToken() : undefined;

  await app.register(helmet, config.dashboardDir ? { contentSecurityPolicy } : {});
  await app.register(cors, {
    origin: config.corsOrigins.length > 0 ? config.corsOrigins : false,
    // @fastify/cors defaults `methods` to GET,HEAD,POST — which omits PUT and so
    // breaks the browser preflight for scene-proxy registration
    // (PUT /api/v1/scenes/:id/representation). DELETE is needed for the metadata
    // write path (#310: removing an annotation, a term, a saved analysis) and for
    // ending an MCP session over `/mcp` (#313). PATCH updates a subscription
    // (PATCH /api/v1/subscriptions/:id). List the verbs the HTTP API uses.
    methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"],
    // Streamable HTTP returns the session id in a response header the client has
    // to echo back; a browser cannot read it unless it is explicitly exposed.
    ...(config.mcpHttpEnabled ? { exposedHeaders: ["Mcp-Session-Id"] } : {}),
    // `allowedHeaders` is deliberately left unset: the plugin then reflects the
    // browser's `Access-Control-Request-Headers`, which already covers the MCP
    // request headers (`Mcp-Session-Id`, `Mcp-Protocol-Version`, `Last-Event-ID`)
    // without narrowing what every other client may send today.
    // When a page closes, the SDK sends with `navigator.sendBeacon` (ADR 0064), always in
    // credentials mode `include`. With a non-safelisted `application/json` body
    // that triggers a credentialed CORS preflight, so the response must echo
    // `Access-Control-Allow-Credentials: true` or the browser drops the beacon —
    // breaking cross-origin ingestion (the common self-host layout: app and
    // collector on different origins). Safe here because `origin` is an explicit
    // allow-list, never `*`. Anonymous ingestion needs no cookies; this only
    // satisfies the preflight that sendBeacon forces.
    credentials: true,
  });
  // Resolve `x-api-key` once, before the rate limiter runs, so (a) a key with
  // its own budget is throttled per key rather than per client IP and (b) the
  // handlers and the audit hook reuse one metadata lookup per request (#309).
  // Instance-level `onRequest` hooks run before the route-level hook the
  // rate-limit plugin installs, so registration order here is load-bearing.
  app.decorateRequest("resolvedKey", null);
  app.decorateRequest("auditRowCount", null);
  app.decorateRequest("auditParams", null);
  app.addHook("onRequest", async (request) => {
    // MCP clients send `Authorization: Bearer <key>`; fold it into `x-api-key`
    // first so there is still one key-resolution path (#313).
    if (config.mcpHttpEnabled) normalizeMcpBearer(request);
    // A route that hands out a credential must not trust a key that may just have
    // been revoked, so it skips the lookup cache.
    const fresh = request.routeOptions.config.freshKey === true;
    await attachApiKey(request, fresh ? deps.store : store);
  });

  await app.register(rateLimit, {
    // A key carrying its own `rate_limit_max` / `rate_limit_window_ms` is
    // bucketed on the key id with those values; everything else (including
    // keyless ingest) keeps the global per-client-IP budget.
    max: (request) => request.resolvedKey?.rateLimit?.max ?? config.rateLimitMax,
    timeWindow: (request) => request.resolvedKey?.rateLimit?.windowMs ?? config.rateLimitWindowMs,
    // `normalizeIP` is exactly what the plugin's own default key generator uses,
    // so requests without a per-key budget keep their existing IPv6-aware bucket.
    keyGenerator: (request) =>
      request.resolvedKey?.rateLimit ? `key:${request.resolvedKey.keyId}` : normalizeIP(request.ip),
    // A read the collector dispatched to itself for an MCP tool call is already
    // paid for: the `POST /mcp` that carried the call went through this same
    // limiter on the caller's bucket. Charging the inner read again would halve
    // every key's effective allowance over the hosted transport.
    allowList: (request) => isInternalDispatch(request, internalDispatchToken),
  });

  // Audit every authenticated, non-dashboard request (ADR 0051 §7). Registered
  // after the rate limiter so a throttled request is still recorded.
  registerAuditHooks(app, store, config, internalDispatchToken);
  const stopAuditRetention = startAuditRetention(app, store, config);
  app.addHook("onClose", async () => stopAuditRetention());
  const stopEventRetention = startEventRetention(app, store, config);
  app.addHook("onClose", async () => stopEventRetention());

  // Record every route's Zod schemas as they are registered, so the generated
  // OpenAPI document describes each parameter with the *same* schema that
  // validates the request (ADR 0051 §1). The hook must be installed before the
  // route plugins below; the array it fills is complete once `app.ready()` has
  // resolved, which is always before `metaRoutes` serves its first request.
  const routeSchemas = collectRouteSchemas(app);

  app.get("/health", async () => ({ status: "ok" }));

  await app.register(collectRoutes, { store, config, liveBus });
  // One SSE budget for the whole collector: the live endpoints and the
  // conditional-subscription stream hold the same kind of socket, so
  // `LIVE_MAX_CONNECTIONS` bounds their total rather than each of them.
  const sseConnections = createConnectionLimiter(config.liveMaxConnections);
  // The store itself, not the cache: these routes only use it to check the key that
  // asks for a live token (`freshKey`).
  await app.register(liveRoutes, {
    store: deps.store,
    config,
    liveBus,
    connections: sseConnections,
  });
  await app.register(queryRoutes, { store, config });
  // The query DSL (ADR 0051 §3): one route that can run any registry metric.
  await app.register(queryDslRoutes, { store });
  // The metadata write path (#310) is its own plugin so the read API above stays
  // exactly what it is — aggregate and read-only — and so the `annotate`-gated
  // surface is one file to inspect.
  await app.register(metadataRoutes, { store });
  // Declarative panel specs (#315) — the same `annotate`-gated surface, kept
  // in its own plugin so what the dashboard can be asked to *render* is one
  // file to inspect.
  await app.register(panelRoutes, { store });
  // Collector-hosted MCP over Streamable HTTP (ADR 0051 §7). Opt-in: without
  // `COLLECTOR_MCP_HTTP` the route does not exist.
  if (config.mcpHttpEnabled && internalDispatchToken != null) {
    await app.register(mcpRoutes, { store, config, internalDispatchToken });
  }
  // Session narrative (#314): its own plugin so it does not inherit the query
  // plugin's `format` hook, which knows only the three shared envelopes.
  await app.register(narrativeRoutes, { store, config });
  // The project context document (#308). Its glossary and recent annotations
  // come from the metadata write path (#310) through the narrow provider seam,
  // which now has a real default reading the store.
  await app.register(contextRoutes, {
    store,
    config,
    metadata: deps.projectMetadata ?? storeProjectMetadata(store),
  });
  // Derived reads over the query surface (ADR 0051 §4): `baseline` and `movers`.
  // Its own plugin so the envelope hook and the metric-resolution 400s stay
  // scoped to the two insight routes.
  await app.register(insightRoutes, { store });
  // Conditional subscriptions (ADR 0051 §6): the CRUD resource, the firing log
  // and the SSE stream. The scheduler behind them is created unconditionally —
  // the routes need it for `POST …/test` even when evaluation is off — but only
  // `reload()` installs timers, and that is gated on `COLLECTOR_SUBSCRIPTIONS`.
  const subscriptionStream = createSubscriptionStream();
  const scheduler = createSubscriptionScheduler({
    store,
    config,
    liveBus,
    stream: subscriptionStream,
    log: app.log,
    fetchImpl: deps.fetchImpl,
  });
  await app.register(subscriptionRoutes, {
    store,
    config,
    scheduler,
    stream: subscriptionStream,
    connections: sseConnections,
  });
  app.addHook("onClose", async () => {
    scheduler.stop();
    subscriptionStream.stop();
  });
  if (config.subscriptions) {
    // After `ready()`, so a store that is still migrating on boot is not read
    // mid-migration; a failure only logs, because an unreadable subscription
    // table must not stop the collector serving.
    app.addHook("onReady", async () => {
      try {
        await scheduler.reload();
      } catch (err) {
        app.log.warn({ err }, "failed to start the subscription scheduler");
      }
    });
  }
  await app.register(metaRoutes, { routeSchemas });

  // All-in-one: serve a pre-built static dashboard from `dashboardDir`. The API
  // routes above (`/health`, `/api/v1/*`) are matched first; everything else
  // falls through to the static files. Unmatched GET navigations (the SPA deep
  // links `/projects/:id`...) are served `index.html` so refresh/shared links
  // resolve client-side.
  if (config.dashboardDir) {
    await app.register(fastifyStatic, {
      root: config.dashboardDir,
      prefix: "/",
      wildcard: false,
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === "GET" && !req.url.startsWith("/api/v1/") && req.url !== "/health") {
        return reply.type("text/html").sendFile("index.html");
      }
      return reply.code(404).send({ error: "Not Found" });
    });
  }

  return app;
}
