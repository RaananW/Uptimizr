// @ts-check
import { URL } from "node:url";
import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import starlightLlmsTxt from "starlight-llms-txt";
import { readLastUpdatedBySlug } from "./lastmod.mjs";

const lastUpdatedBySlug = readLastUpdatedBySlug();

// https://astro.build/config
export default defineConfig({
  site: "https://www.uptimizr.com",
  base: "/docs",
  // Starlight 0.43 stopped forcing `:where()` scoping and follows Astro's default
  // attribute selectors, which are more specific. Keep `where` so the overrides in
  // src/styles/theme.css still win over Starlight's component styles.
  scopedStyleStrategy: "where",
  integrations: [
    // Starlight skips its own sitemap when this one is present, so we can add `lastmod`.
    sitemap({
      serialize(item) {
        const slug = new URL(item.url).pathname.replace(/^\/docs\/?/, "").replace(/\/$/, "");
        const lastmod = lastUpdatedBySlug.get(slug);
        return lastmod ? { ...item, lastmod } : item;
      },
    }),
    starlight({
      title: "Uptimizr Docs",
      description:
        "Documentation for Uptimizr — open-source, privacy-first 3D analytics for three.js, " +
        "Babylon.js, PlayCanvas and other WebGL and WebGPU scenes.",
      // Starlight sets the Open Graph title, description and URL per page but no image, so shared
      // docs links would get no preview card. Reuse the marketing site's card, served at the root.
      head: [
        {
          tag: "meta",
          attrs: { property: "og:image", content: "https://www.uptimizr.com/og.png" },
        },
        { tag: "meta", attrs: { property: "og:image:width", content: "1200" } },
        { tag: "meta", attrs: { property: "og:image:height", content: "630" } },
        {
          tag: "meta",
          attrs: { property: "og:image:alt", content: "Uptimizr — 3D analytics for the web" },
        },
        {
          tag: "meta",
          attrs: { name: "twitter:image", content: "https://www.uptimizr.com/og.png" },
        },
      ],
      // Emit /docs/llms.txt (an index) and /docs/llms-full.txt (every page, inlined)
      // at build time, so an agent can read the docs without crawling the HTML —
      // the site-level companion to the packaged `llms.txt` files (ADR 0017).
      plugins: [
        starlightLlmsTxt({
          projectName: "Uptimizr",
          description:
            "Open-source, privacy-first analytics for 3D scenes: view-direction and click " +
            "heatmaps, mesh interactions, navigation, performance, WebXR, session replay, and " +
            "an AI-first agent layer (semantic metric registry, OpenAPI, MCP server).",
          details: [
            "Self-hosted: a single Fastify collector writes to an embedded DuckDB file by default,",
            "with optional Postgres, SQL Server and ClickHouse stores. Connectors exist for",
            "Babylon.js, three.js, PlayCanvas, react-three-fiber, A-Frame and Unity/Godot/Unreal",
            "web exports.",
            "",
            "Agents: the collector's read API is generated from a semantic metric registry",
            "(`@uptimizr/metrics`), served as OpenAPI 3.1 at `/api/v1/openapi.json` and as MCP",
            "tools by `@uptimizr/mcp`. Prefer `format=summary` on aggregate reads.",
          ].join("\n"),
          optionalLinks: [
            {
              label: "GitHub repository",
              url: "https://github.com/RaananW/Uptimizr",
              description: "Source, ADRs, and the integration reference.",
            },
            {
              label: "Live demo",
              url: "https://demo.uptimizr.com",
              description: "Playground + dashboard running entirely in the browser.",
            },
          ],
          // Topic-scoped subsets (served at /docs/_llms-txt/<slug>.txt) so an agent can load
          // just the part of the docs its task needs instead of the ~500 KB complete set.
          customSets: [
            {
              label: "Guides by goal",
              description:
                "what 3D analytics is, task-focused guides, and how Uptimizr compares with other tools",
              paths: ["learn", "learn/**"],
            },
            {
              label: "SDK and connectors",
              description: "installing the SDK and every 3D engine connector",
              paths: ["connectors/**"],
            },
            {
              label: "Capturing and using data",
              description:
                "configuration, mesh tracking, custom events, sessions, performance, replay, overlays and dashboard panels",
              paths: [
                "guides/configuration",
                "guides/mesh-tracking",
                "guides/events",
                "guides/multi-scene",
                "guides/sessions",
                "guides/performance",
                "guides/replay",
                "guides/replay/live",
                "guides/replay/controls",
                "guides/replay/security",
                "guides/overlays",
                "guides/screen-overlay",
                "guides/custom-panels",
              ],
            },
            {
              label: "AI and agents",
              description: "the agent layer: metric registry, MCP server and in-browser assistant",
              paths: ["guides/agents", "guides/mcp", "guides/assistant"],
            },
            {
              label: "HTTP API",
              description: "ingestion, query, metadata and project-context endpoints, and auth",
              paths: ["api/**"],
            },
            {
              label: "Deploy and self-host",
              description: "running the collector and dashboard, privacy and configuration",
              paths: ["deploy/**"],
            },
          ],
          // Keep llms-small.txt genuinely small: the getting-started path, concepts, the
          // connector overview and the core guides. The per-engine pages, the generated query
          // table and the long reference pages stay in llms-full.txt and the sets above.
          exclude: [
            "contributing",
            "learn",
            "learn/**",
            "connectors/!(overview)",
            "guides/assistant",
            "guides/custom-panels",
            "api/query",
            "deploy/dashboard",
          ],
        }),
      ],
      logo: {
        light: "./src/assets/logo-lockup-light.svg",
        dark: "./src/assets/logo-lockup.svg",
        replacesTitle: true,
      },
      favicon: "/favicon.svg",
      customCss: ["./src/styles/theme.css"],
      components: {
        // Inject Vercel Web Analytics into every page's <head>.
        Head: "./src/components/Head.astro",
      },
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/RaananW/Uptimizr",
        },
        // Served by the marketing site on the same host, outside this site's `/docs` base.
        { icon: "rss", label: "Blog", href: "/blog/" },
      ],
      editLink: {
        baseUrl: "https://github.com/RaananW/Uptimizr/edit/main/oss/apps/docs/",
      },
      sidebar: [
        {
          label: "Start here",
          items: [
            { label: "Introduction", slug: "introduction" },
            { label: "Quickstart", slug: "quickstart" },
            { label: "Concepts", slug: "concepts" },
            { label: "Contributing", slug: "contributing" },
          ],
        },
        {
          label: "Guides by goal",
          items: [
            { label: "What is 3D analytics?", slug: "learn" },
            { label: "Ask an AI agent", slug: "learn/ai-agent-3d-analytics" },
            { label: "Analytics for three.js", slug: "learn/threejs-analytics" },
            { label: "Analytics for Babylon.js", slug: "learn/babylonjs-analytics" },
            { label: "React Three Fiber analytics", slug: "learn/react-three-fiber-analytics" },
            { label: "Heatmaps for three.js", slug: "learn/threejs-heatmaps" },
            { label: "Track object clicks in three.js", slug: "learn/track-object-clicks-threejs" },
            { label: "Google Analytics and 3D scenes", slug: "learn/google-analytics-3d-scenes" },
            { label: "Session replay for WebGL", slug: "learn/webgl-session-replay" },
            { label: "Measure real-user FPS", slug: "learn/webgl-real-user-performance" },
            { label: "Analytics for WebGPU apps", slug: "learn/webgpu-analytics" },
            { label: "Product configurators", slug: "learn/3d-product-configurator-analytics" },
            { label: "Unity, Godot and Unreal", slug: "learn/unity-godot-unreal-web-analytics" },
            { label: "Uptimizr vs Cognitive3D", slug: "learn/cognitive3d-alternative" },
            {
              label: "Uptimizr vs PostHog and Mixpanel",
              slug: "learn/posthog-mixpanel-3d-analytics",
            },
          ],
        },
        {
          label: "SDK & connectors",
          items: [
            { label: "Overview", slug: "connectors/overview" },
            { label: "Install via CDN / script tag", slug: "connectors/cdn" },
            { label: "Playgrounds & online editors", slug: "connectors/playgrounds" },
            { label: "Babylon.js", slug: "connectors/babylon" },
            { label: "Babylon Lite", slug: "connectors/babylon-lite" },
            { label: "three.js", slug: "connectors/three" },
            { label: "PlayCanvas", slug: "connectors/playcanvas" },
            { label: "react-three-fiber", slug: "connectors/r3f" },
            { label: "A-Frame", slug: "connectors/aframe" },
            { label: "Web exports (Unity/Godot/Unreal)", slug: "connectors/web-export" },
            { label: "Unity", slug: "connectors/unity" },
            { label: "Godot", slug: "connectors/godot" },
            { label: "Unreal", slug: "connectors/unreal" },
            { label: "sdk-core (advanced)", slug: "connectors/sdk-core" },
            { label: "Write your own client", slug: "connectors/write-your-own-client" },
          ],
        },
        {
          label: "Capturing data",
          items: [
            { label: "Configuration reference", slug: "guides/configuration" },
            { label: "Mesh & object tracking", slug: "guides/mesh-tracking" },
            { label: "Custom events & input", slug: "guides/events" },
            { label: "Multi-scene experiences", slug: "guides/multi-scene" },
            { label: "Sessions & lifecycle", slug: "guides/sessions" },
            { label: "Performance & diagnostics", slug: "guides/performance" },
          ],
        },
        {
          label: "Using your data",
          items: [
            { label: "Session replay", slug: "guides/replay" },
            { label: "Follow a live session", slug: "guides/replay/live" },
            { label: "Playback controls", slug: "guides/replay/controls" },
            { label: "Replay in a browser, safely", slug: "guides/replay/security" },
            { label: "In-scene heatmap overlays", slug: "guides/overlays" },
            { label: "Draw marks over a scene", slug: "guides/screen-overlay" },
            { label: "Custom dashboard panels", slug: "guides/custom-panels" },
          ],
        },
        {
          label: "AI & agents",
          items: [
            { label: "Building agents on Uptimizr", slug: "guides/agents" },
            { label: "MCP server (AI agents)", slug: "guides/mcp" },
            { label: "In-browser assistant (LLM)", slug: "guides/assistant" },
          ],
        },
        {
          label: "HTTP API",
          items: [
            { label: "Overview & auth", slug: "api/overview" },
            { label: "Ingestion", slug: "api/ingestion" },
            { label: "Query endpoints", slug: "api/query" },
            { label: "Metadata endpoints", slug: "api/metadata" },
            { label: "Project context", slug: "api/context" },
          ],
        },
        {
          label: "Deploy & self-host",
          items: [
            { label: "Run the collector", slug: "deploy/collector" },
            { label: "Serve the dashboard", slug: "deploy/dashboard" },
            { label: "Privacy & configuration", slug: "deploy/privacy" },
          ],
        },
      ],
    }),
  ],
});
