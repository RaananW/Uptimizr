/**
 * `@uptimizr/replay` — re-drive a captured session in the user's own 3D scene.
 *
 * The core (`createReplaySession`, `ReplayPlayer`, `fetchSessionEvents`) is framework-agnostic. Engine
 * drivers live behind subpaths, e.g. `@uptimizr/replay/babylon`. A replay driver
 * only reads/writes the scene — it never emits analytics events (ADR 0006).
 */

export { createReplaySession } from "./session.js";
export type { ReplaySession, ReplaySessionEventMap, ReplaySessionOptions } from "./session.js";
export type { ReplayOverlayOptions } from "./overlay/replayOverlay.js";
export type { ReplayCallbackOptions } from "./drivers/callbacks.js";
export { ReplayPlayer } from "./player.js";
export { fetchSessionEvents, fetchSessionEventsStream } from "./fetchSession.js";
export type { FetchSessionOptions, StreamSessionOptions } from "./fetchSession.js";
export type {
  ReplayController,
  ReplayDriver,
  ReplayEventMap,
  ReplayHandle,
  ReplayMode,
  ReplayOptions,
  ReplayTimeline,
  PlayerEnv,
} from "./types.js";
export { reconstructRigidSubtree } from "./reconstruct.js";
export type {
  ReconstructRigidSubtreeOptions,
  ReconstructedMesh,
  RigidTransform,
  RootTransform,
  Vec3 as ReconstructVec3,
  Quat as ReconstructQuat,
} from "./reconstruct.js";
export { createCollectorSource } from "./source/collectorSource.js";
export { ReplayAccessError } from "./errors.js";
export type { ReplayAccessErrorOptions, ReplayAccessReason } from "./errors.js";
export type {
  CollectorAuth,
  CollectorSourceOptions,
  LiveFollowOptions,
  LiveHooks,
  LiveStatus,
  LiveTransport,
  ReplaySource,
} from "./source/types.js";
