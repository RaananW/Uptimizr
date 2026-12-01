// The contract between the session replay's engine-free controller and its two
// render backends (ADR 0056). Type-only: importing this file loads no engine.

import type { CollectorApi, SceneProxyMesh } from "../../../api";
import type { Vec3Tuple } from "../../lib/panelScene";
import type { CameraPose, Glow, OrbitPose, ReplayTracks, Segment } from "./model";
import type { TimelineLane } from "./timeline";

/** A session's events and scene, fetched before any engine starts. */
export interface ReplayData {
  tracks: ReplayTracks;
  /** The whole registered scene proxy over the session's time window (ADR 0040). */
  proxyMeshes: SceneProxyMesh[];
  /** The session's first event time, for the live backdrop refresh. */
  sinceTs: number;
}

/** A tracked actor's marker. */
export interface ActorMarker {
  /** Show the marker at `position`, or hide it with `null`. */
  place(position: Vec3Tuple | null): void;
}

/** A world point projected onto the canvas, in CSS pixels. */
export interface ScreenPoint {
  x: number;
  y: number;
  /** False when the point is behind the camera or beyond its clip range. */
  visible: boolean;
}

/** A model loaded as the backdrop. */
export interface LoadedModel {
  meshCount: number;
  dispose(): void;
}

/** What the controller asks of an engine. Every call is cheap enough per frame. */
export interface ReplayRenderer {
  /** Draw these proxy AABBs as wireframe boxes (the list only ever grows). */
  setProxyBoxes(meshes: readonly SceneProxyMesh[]): void;
  /** Show or hide the proxy boxes (hidden while a model is loaded). */
  setProxyBoxesVisible(visible: boolean): void;
  addActorMarker(rgb: readonly [number, number, number]): ActorMarker;
  /** Size the camera marker to the scene. */
  setMarkerScale(scale: number): void;
  /** Put the orbit camera exactly at `pose`. */
  frameOrbit(pose: OrbitPose): void;
  /**
   * Show the recorded camera: in birdview as a marker, gaze line and cone; in
   * follow mode by looking through it. `null` hides it.
   */
  setCamera(pose: CameraPose | null, follow: boolean): void;
  setPersistentMarks(segments: readonly Segment[]): void;
  setTrails(rays: readonly Segment[], hits: readonly Segment[]): void;
  setGlow(glow: Glow | null): void;
  /** Project a world point through the active camera. */
  project(point: Vec3Tuple): ScreenPoint;
  zoom(factor: number): void;
  /** Load a `.glb`/`.gltf` into the scene. */
  loadModel(file: File): Promise<LoadedModel>;
  /**
   * Start drawing. `beforeFrame` runs on every animation frame and returns true
   * when it changed the scene; `afterRender` runs after each drawn frame.
   */
  start(loop: { beforeFrame(now: number): boolean; afterRender(): void }): void;
  dispose(): void;
}

/** A backend module's entry point. */
export type BuildReplayRenderer = (inputs: {
  canvas: HTMLCanvasElement;
  inputTarget: HTMLElement;
}) => Promise<ReplayRenderer>;

/** The view's state the controller reads each frame, through refs. */
export interface ReplayViewState {
  hidden(): ReadonlySet<string>;
  view(): "birdview" | "follow";
  showLabels(): boolean;
  /** The floating label elements, in `onProxyLabels` / `onActorLabels` order. */
  proxyLabelEls(): readonly (HTMLElement | null)[];
  actorLabelEls(): readonly (HTMLElement | null)[];
}

/** What the controller reports back to the view. */
export interface ReplayCallbacks {
  onProgress(ms: number): void;
  onDuration(ms: number): void;
  onPlaying(playing: boolean): void;
  onFollowing(following: boolean): void;
  onTimeline(lanes: TimelineLane[]): void;
  onProxyLabels(names: string[]): void;
  onActorLabels(names: string[]): void;
  onHighlightedMesh(name: string | null): void;
}

/** Everything a replay scene needs. */
export interface ReplaySceneInputs {
  canvas: HTMLCanvasElement;
  inputTarget: HTMLElement;
  api: CollectorApi;
  data: ReplayData;
  isLive: boolean;
  state: ReplayViewState;
  callbacks: ReplayCallbacks;
}
