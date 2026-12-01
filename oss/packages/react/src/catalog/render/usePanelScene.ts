// The lifecycle every 3D panel shares (ADR 0056): pick a render backend, load
// only that backend's module, build the scene on the panel's canvas, and tear it
// down again.
//
// - The backend is chosen when the panel mounts (`detectRenderBackend`): Babylon
//   Lite on WebGPU, else Babylon core over WebGL. Each backend is a dynamic
//   import supplied by the panel, so neither engine is in the initial bundle.
// - Every build gets a FRESH canvas (`canvasKey` changes): when a structural
//   input changes, and when Lite fails to start and the panel falls back to core.
//   A core engine releases its WebGL context on dispose (`loseContextOnDispose`),
//   so a canvas it leaves behind is dead; and a canvas that held a WebGPU context
//   can never get a WebGL one.
// - Builds on one canvas are chained. Two engines must never share a canvas:
//   they share its GPU context, so disposing a stale one (React StrictMode's
//   mount-unmount-mount in development) would kill the live one's context.

import { useEffect, useRef, useState, type RefObject } from "react";

import { detectRenderBackend, type RenderBackend } from "./backend";

/** What the panel shows instead of (or over) its canvas. */
export type PanelPhase = "loading" | "ready" | "empty" | "error";

/** A built panel scene, whichever engine draws it. */
export interface PanelSceneHandle {
  dispose(): void;
}

/** Options for {@link usePanelScene}. */
export interface UsePanelSceneOptions<I, S extends PanelSceneHandle> {
  /** Whether there is anything to draw; `false` shows the empty state and builds nothing. */
  enabled: boolean;
  /** Load the backend module (a dynamic import) and return its build function. */
  load: (backend: RenderBackend) => Promise<(inputs: I) => Promise<S>>;
  /** The build inputs for `canvas`. Read live data through refs, never capture it. */
  inputs: (canvas: HTMLCanvasElement) => I;
  /** Shown when the build fails for a reason other than Lite failing to start. */
  errorMessage: string;
  /** Structural inputs: the scene is rebuilt when one changes. Data changes are not. */
  deps: readonly unknown[];
  /** Runs after the built scene is disposed (e.g. clear a hover tooltip). */
  onTeardown?: () => void;
}

/** The panel's view of its scene. */
export interface PanelScene<S> {
  canvasRef: RefObject<HTMLCanvasElement | null>;
  /** Key for the `<canvas>`: changes when the panel falls back to a fresh canvas. */
  canvasKey: string;
  /** The built scene, or `null` until it is ready. */
  sceneRef: RefObject<S | null>;
  phase: PanelPhase;
  error: string | null;
}

/** Build and own a panel's 3D scene on the right backend (see the module comment). */
export function usePanelScene<I, S extends PanelSceneHandle>(
  options: UsePanelSceneOptions<I, S>,
): PanelScene<S> {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sceneRef = useRef<S | null>(null);
  const [phase, setPhase] = useState<PanelPhase>("loading");
  const [error, setError] = useState<string | null>(null);
  const [forceCore, setForceCore] = useState(false);
  // Settles once the previous build has finished AND been disposed.
  const buildChainRef = useRef<Promise<void>>(Promise.resolve());
  // The callbacks change identity every render; the effect reads the latest.
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const { enabled } = options;
  // Bumped whenever a structural input changes, so the rebuild gets a new canvas.
  const depsRef = useRef(options.deps);
  const generationRef = useRef(0);
  if (!sameDeps(depsRef.current, options.deps)) {
    depsRef.current = options.deps;
    generationRef.current += 1;
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    if (!enabled) {
      setPhase("empty");
      return;
    }

    let disposed = false;
    let built: S | null = null;
    setPhase("loading");
    setError(null);
    const opts = optionsRef.current;
    const inputs = opts.inputs(canvas);

    const previous = buildChainRef.current;
    const run = (async () => {
      try {
        await previous;
        if (disposed) return;
        const backend: RenderBackend = forceCore ? "core" : await detectRenderBackend();
        const build = await opts.load(backend);
        // Bail before creating an engine if this build was superseded meanwhile.
        if (disposed) return;
        let scene: S;
        try {
          scene = await build(inputs);
        } catch (err) {
          if (disposed || backend !== "lite") throw err;
          console.warn("[uptimizr] Babylon Lite failed to start; using the WebGL fallback.", err);
          setForceCore(true);
          return;
        }
        if (disposed) {
          scene.dispose();
          return;
        }
        built = scene;
        sceneRef.current = scene;
        canvas.dataset.renderer = backend;
        setPhase("ready");
      } catch (err) {
        if (disposed) return;
        setPhase("error");
        setError(err instanceof Error ? err.message : opts.errorMessage);
      }
    })();
    buildChainRef.current = run;

    return () => {
      disposed = true;
      sceneRef.current = null;
      built?.dispose();
      optionsRef.current.onTeardown?.();
    };
    // `deps` are the panel's structural inputs; the callbacks are read through
    // `optionsRef`, so they never trigger a rebuild.
  }, [enabled, forceCore, ...options.deps]);

  const canvasKey = `${forceCore ? "core" : "auto"}-${generationRef.current}`;
  return { canvasRef, canvasKey, sceneRef, phase, error };
}

function sameDeps(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
}
