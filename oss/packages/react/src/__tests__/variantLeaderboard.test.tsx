import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { CollectorApi, QueryParams, VariantLeaderboardRow } from "../../api";
import {
  VariantLeaderboardView,
  formatDwell,
  formatRate,
} from "../catalog/views/VariantLeaderboard";
import { variantLeaderboardPanel } from "../catalog/ossPanelCatalog";
import type { PanelContext } from "../panels/contract";

afterEach(cleanup);

const rows = (over?: Partial<VariantLeaderboardRow>): VariantLeaderboardRow[] => [
  {
    variant: "red",
    views: 6,
    sessions: 4,
    conversions: 0,
    avgDwellMs: 2000,
    conversionRate: 0,
    ...over,
  },
  { variant: "blue", views: 3, sessions: 3, conversions: 0, avgDwellMs: 0, conversionRate: 0 },
  {
    variant: "add_to_cart",
    views: 2,
    sessions: 2,
    conversions: 0,
    avgDwellMs: 0,
    conversionRate: 0,
  },
];

describe("formatDwell", () => {
  it("shows an em dash when there is no later boundary", () => {
    expect(formatDwell(0)).toBe("—");
    expect(formatDwell(-5)).toBe("—");
  });
  it("scales the unit with the magnitude", () => {
    expect(formatDwell(450)).toBe("450 ms");
    expect(formatDwell(2500)).toBe("2.5 s");
    expect(formatDwell(42000)).toBe("42 s");
    expect(formatDwell(90000)).toBe("1.5 min");
  });
});

describe("formatRate", () => {
  it("is an em dash until a success event is chosen", () => {
    expect(formatRate(0.5, false)).toBe("—");
  });
  it("renders a percentage once a success event is chosen", () => {
    expect(formatRate(0, true)).toBe("0%");
    expect(formatRate(0.75, true)).toBe("75%");
    expect(formatRate(0.032, true)).toBe("3.2%");
  });
});

describe("VariantLeaderboardView (#150)", () => {
  it("shows an empty state when there are no variants", () => {
    render(<VariantLeaderboardView initialRows={[]} api={{} as CollectorApi} params={{}} />);
    expect(screen.getByText(/No configurator variants/i)).toBeTruthy();
  });

  it("ranks variants and hides conversion until a success event is picked", () => {
    render(<VariantLeaderboardView initialRows={rows()} api={{} as CollectorApi} params={{}} />);
    // Ranked list carries the variant names (also appear as picker options).
    expect(screen.getAllByText("red").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("blue").length).toBeGreaterThanOrEqual(1);
    // Conversion column is "—" for every row before a success event is chosen.
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
  });

  it("re-fetches with the chosen success event and shows conversion rates", async () => {
    const variantLeaderboard = vi.fn().mockResolvedValue([
      {
        variant: "red",
        views: 6,
        sessions: 4,
        conversions: 3,
        avgDwellMs: 2000,
        conversionRate: 0.75,
      },
      { variant: "blue", views: 3, sessions: 3, conversions: 0, avgDwellMs: 0, conversionRate: 0 },
    ]);
    const api = { variantLeaderboard } as unknown as CollectorApi;
    render(<VariantLeaderboardView initialRows={rows()} api={api} params={{ scene: "shop" }} />);

    fireEvent.change(screen.getByRole("combobox"), { target: { value: "add_to_cart" } });

    await waitFor(() => expect(variantLeaderboard).toHaveBeenCalledTimes(1));
    expect(variantLeaderboard).toHaveBeenCalledWith(
      { conversion: { type: "custom", name: "add_to_cart" } },
      { scene: "shop" },
      { signal: expect.any(AbortSignal) },
    );
    await waitFor(() => expect(screen.getByText("75%")).toBeTruthy());
  });

  describe("with a success event chosen", () => {
    const converted = (conversionRate: number) =>
      rows().map((row) => ({ ...row, conversionRate, conversions: 1 }));

    /** Render the view, choose `add_to_cart`, and wait for its rates. */
    async function choose() {
      const variantLeaderboard = vi.fn().mockResolvedValue(converted(0.75));
      const api = { variantLeaderboard } as unknown as CollectorApi;
      const view = (params: QueryParams, scope: string, initialRows = rows()) => (
        <VariantLeaderboardView initialRows={initialRows} api={api} params={params} scope={scope} />
      );
      const base = rows();
      const { rerender } = render(view({ until: 1 }, "lobby", base));
      const select = screen.getByRole<HTMLSelectElement>("combobox");
      fireEvent.change(select, { target: { value: "add_to_cart" } });
      await waitFor(() => expect(screen.getAllByText("75%")).toHaveLength(3));
      variantLeaderboard.mockClear();
      return { base, rerender, view, select, variantLeaderboard };
    }

    it("keeps it, and the rates on screen, across a live refresh", async () => {
      const { base, rerender, view, select, variantLeaderboard } = await choose();
      let answer = (_: VariantLeaderboardRow[]) => {};
      variantLeaderboard.mockReturnValue(new Promise((resolve) => (answer = resolve)));

      // The window moves first and the new rows follow, which must cost one request.
      rerender(view({ until: 2 }, "lobby", base));
      rerender(view({ until: 2 }, "lobby", rows()));
      expect(variantLeaderboard).toHaveBeenCalledTimes(1);
      expect(select.value).toBe("add_to_cart");
      expect(screen.getAllByText("75%")).toHaveLength(3);

      answer(converted(0.5));
      await waitFor(() => expect(screen.getAllByText("50%")).toHaveLength(3));
      expect(variantLeaderboard).toHaveBeenLastCalledWith(
        { conversion: { type: "custom", name: "add_to_cart" } },
        { until: 2 },
        { signal: expect.any(AbortSignal) },
      );
    });

    it("lets go of it when the filters change", async () => {
      const { rerender, view, select } = await choose();
      rerender(view({ until: 1, scene: "shop" }, "shop"));
      expect(select.value).toBe("");
      expect(screen.queryByText("75%")).toBeNull();
    });

    it("doesn't bring it back when the filters return", async () => {
      const { rerender, view, select } = await choose();
      rerender(view({ until: 1, scene: "shop" }, "shop"));
      rerender(view({ until: 1 }, "lobby"));
      expect(select.value).toBe("");
      expect(screen.queryByText("75%")).toBeNull();
    });

    it("tells a filter change from a live refresh in the catalog panel", async () => {
      const api = { variantLeaderboard: async () => converted(0.75) } as unknown as CollectorApi;
      const panel = (scene: string, until: number) => {
        const ctx = {
          api,
          surface: "overview",
          filters: { window: "1h", scene },
          params: { scene, until },
          settings: {},
        } as unknown as PanelContext;
        return <>{variantLeaderboardPanel.render({ data: rows(), ctx })}</>;
      };
      const { rerender } = render(panel("lobby", 1));
      const select = screen.getByRole<HTMLSelectElement>("combobox");
      fireEvent.change(select, { target: { value: "add_to_cart" } });
      await waitFor(() => expect(screen.getAllByText("75%")).toHaveLength(3));
      rerender(panel("lobby", 2));
      expect(select.value).toBe("add_to_cart");
      rerender(panel("shop", 2));
      expect(select.value).toBe("");
    });

    it("lets go of it when the event is no longer in range", async () => {
      const { rerender, view, select } = await choose();
      rerender(view({ until: 2 }, "lobby", rows().slice(0, 2)));
      expect(select.value).toBe("");
      expect(screen.queryByText("75%")).toBeNull();
    });
  });
});
