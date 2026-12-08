/** @type {import('next').NextConfig} */
// Set `DASHBOARD_STATIC=1` to produce a self-contained static export (`out/`)
// that the collector can serve as an all-in-one bundle. In that mode there is
// no Next server, so build-time rewrites don't apply — the static host (the
// collector) is responsible for the SPA deep-link fallback.
const isStatic = process.env.DASHBOARD_STATIC === "1";

// Optional sub-path the static export is served under (e.g. `/dashboard` when the
// embedded demo mounts the dashboard beside the playground on one origin). Only
// applied when set, so the default root-served build is unaffected.
const basePath = process.env.NEXT_BASE_PATH || undefined;

const nextConfig = {
  reactStrictMode: true,
  // Next 16.3.2+ writes a managed agent-rules block into a per-app
  // AGENTS.md/CLAUDE.md on every dev/build. This repo keeps agent guidance in
  // the root AGENTS.md and .github/instructions, so opt out rather than carry a
  // second, machine-owned instruction surface that dirties the tree each build.
  agentRules: false,
  // Next 16.5 does the same with a block of upgrade reminders, on by default.
  experimental: { agentUpgrade: false },
  ...(isStatic ? { output: "export" } : {}),
  ...(basePath ? { basePath, assetPrefix: basePath } : {}),
  // Expose the base path to the client so public-folder assets (logo, favicon)
  // can be prefixed manually — `assetPrefix` only rewrites `/_next/*`, not raw
  // `<img src="/logo.svg">` paths, which would otherwise 404 under a sub-path.
  env: { NEXT_PUBLIC_BASE_PATH: basePath || "" },
  // Linting runs as its own Turborepo task (`pnpm lint`) with the repo's flat
  // ESLint config. Next 16 removed the build-time lint pass, so no `eslint`
  // key is needed here.
  //
  // The dashboard is a single client-rendered page that mirrors its
  // project/session selection into the URL (`/projects/:id`,
  // `/projects/:id/session/:sid`). Rewrite those deep links back to the root
  // page so a refresh or shared link resolves instead of 404-ing. Static
  // exports skip this (rewrites need a server); the collector serves the SPA
  // fallback for those paths instead.
  ...(isStatic
    ? {}
    : {
        async rewrites() {
          return [
            { source: "/projects/:projectId", destination: "/" },
            { source: "/projects/:projectId/session/:sessionId", destination: "/" },
          ];
        },
      }),
};

export default nextConfig;
