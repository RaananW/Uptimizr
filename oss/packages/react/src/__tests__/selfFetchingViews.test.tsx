import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { CollectorApi, FlowLink, HeatmapBin, MeshCount } from "../api";
import type { PanelContext } from "../panels/contract";
import { flowPanel, meshUvHeatmapPanel } from "../catalog/ossPanelCatalog";
import { MeshUvHeatmapView } from "../catalog/views/MeshUvHeatmap";
import { VariantLeaderboardView } from "../catalog/views/VariantLeaderboard";
import { FlowSankey3DView } from "../catalog/views3d/FlowSankey3D";

/**
 * Bodies that read more than their panel's `load` did. When the filters change they
 * must not show the previous answer as if it were for the new ones, while a live
 * refresh repaints in place.
 */

vi.mock("../catalog/render/usePanelScene", () => ({
  usePanelScene: () => ({
    canvasRef: { current: null },
    canvasKey: "k",
    sceneRef: { current: null },
    phase: "ready",
    error: null,
  }),
}));

/** Reads that stay pending until the test answers them. */
function deferred<T>() {
  const answers: ((value: T) => void)[] = [];
  const read = vi.fn(() => new Promise<T>((resolve) => answers.push(resolve)));
  return { read, answer: (value: T) => act(async () => answers.at(-1)!(value)) };
}

beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("MeshUvHeatmapView", () => {
  const meshes = () => [
    { mesh: "door", count: 2 } as MeshCount,
    { mesh: "lamp", count: 1 } as MeshCount,
  ];

  it("shows its loading state after a filter change, not after a live refresh", async () => {
    const { read, answer } = deferred<HeatmapBin[]>();
    const view = (list: MeshCount[], scope: string) => (
      <MeshUvHeatmapView meshes={list} gridSize={8} scope={scope} fetchHeatmap={read} />
    );
    const first = meshes();
    const { rerender } = render(view(first, "a"));
    expect(screen.getByText("Loading…")).toBeTruthy();
    await answer([]);
    expect(screen.queryByText("Loading…")).toBeNull();

    rerender(view(meshes(), "a"));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Loading…")).toBeNull();
    await answer([]);

    // The same mesh in another scene.
    rerender(view(meshes(), "b"));
    expect(read).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Loading…")).toBeTruthy();
    await answer([]);
    expect(screen.queryByText("Loading…")).toBeNull();

    // While the host still has the old list it marks the panel itself.
    rerender(view(first, "b"));
    await answer([]);
    rerender(view(first, "c"));
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("shows its loading state for another mesh, and the error of a failed read", async () => {
    const { read, answer } = deferred<HeatmapBin[]>();
    render(<MeshUvHeatmapView meshes={meshes()} gridSize={8} fetchHeatmap={read} />);
    await answer([]);
    read.mockRejectedValueOnce(new Error("too many requests"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "lamp" } });
    expect(screen.getByText("Loading…")).toBeTruthy();
    expect(await screen.findByText("too many requests")).toBeTruthy();
  });
});

describe("FlowSankey3DView", () => {
  it("covers the links of other filters until its own query answers", async () => {
    const { read, answer } = deferred<FlowLink[]>();
    const api = { flowHeatmap: read } as unknown as CollectorApi;
    const view = (scene: string, until: number) => (
      <FlowSankey3DView
        links={[]}
        gridSize={8}
        api={api}
        flowQuery={{ scene, until }}
        scope={scene}
      />
    );
    const { rerender } = render(view("a", 1));
    // Seeded with the links the panel loaded for the same filters.
    expect(screen.queryByText("Loading…")).toBeNull();
    await answer([]);

    rerender(view("a", 2));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Loading…")).toBeNull();
    await answer([]);

    rerender(view("b", 2));
    expect(screen.getByText("Loading…")).toBeTruthy();
    await answer([]);
    expect(screen.queryByText("Loading…")).toBeNull();
  });

  it("isn't covered when only something outside its query changed", async () => {
    const { read, answer } = deferred<FlowLink[]>();
    const api = { flowHeatmap: read } as unknown as CollectorApi;
    const query = { scene: "a" };
    const props = { links: [], gridSize: 8, api, flowQuery: query };
    const { rerender } = render(<FlowSankey3DView {...props} scope="80 links" />);
    await answer([]);
    rerender(<FlowSankey3DView {...props} scope="20 links" />);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Loading…")).toBeNull();
  });
});

describe("VariantLeaderboardView", () => {
  it("drops the previous filters' conversion rates, and its loading mark, with the new rows", async () => {
    const { read } = deferred<never>();
    const api = { variantLeaderboard: read } as unknown as CollectorApi;
    const rows = (variant: string) => [
      { variant, views: 1, sessions: 1, avgDwellMs: 0, conversions: 0, conversionRate: 0 },
    ];
    const view = (variant: string) => (
      <VariantLeaderboardView initialRows={rows(variant)} api={api} params={{ scene: variant }} />
    );
    const { rerender, container } = render(view("red"));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "red" } });
    expect(screen.getByText("…")).toBeTruthy();
    rerender(view("blue"));
    expect(container.querySelector("li")!.textContent).toContain("blue");
    expect(screen.queryByText("…")).toBeNull();
  });
});

describe("the catalog panels", () => {
  const ctx = (scene: string, until: number) =>
    ({
      api: { flowHeatmap: async () => [], sceneRepresentation: async () => null },
      surface: "overview",
      params: { scene, until },
      filters: { window: "1h", scene },
      settings: { bins: 8, maxLinks: 80 },
      capabilities: { hasFirstPerson: false },
      live: { enabled: false },
    }) as unknown as PanelContext<never>;

  it("tell their bodies a filter change from a live refresh", async () => {
    const uvScope = (at: PanelContext<never>) =>
      (meshUvHeatmapPanel.render({ data: [], ctx: at }) as { props: { scope: string } }).props
        .scope;
    expect(uvScope(ctx("a", 1))).toBe(uvScope(ctx("a", 2)));
    expect(uvScope(ctx("a", 1))).not.toBe(uvScope(ctx("b", 1)));

    const flowScope = async (at: PanelContext<never>) => {
      const data = await flowPanel.load!({ ...at, signal: new AbortController().signal });
      const body = flowPanel.render({ data, ctx: ctx("later", 9) }) as {
        props: { children: { props: { scope: string } } };
      };
      return body.props.children.props.scope;
    };
    expect(await flowScope(ctx("a", 1))).toBe(await flowScope(ctx("a", 2)));
    expect(await flowScope(ctx("a", 1))).not.toBe(await flowScope(ctx("b", 1)));

    // Neither changes the flow query, so the next live refresh isn't a filter change.
    const a = ctx("a", 1);
    const settings = { ...(a.settings as object), maxLinks: 20 } as never;
    expect(await flowScope({ ...a, settings })).toBe(await flowScope(a));
    const cameraMode = "viewer" as const;
    const filters = { ...a.filters, cameraMode };
    const params = { ...a.params, cameraMode };
    expect(await flowScope({ ...a, filters, params })).toBe(await flowScope(a));
  });
});
