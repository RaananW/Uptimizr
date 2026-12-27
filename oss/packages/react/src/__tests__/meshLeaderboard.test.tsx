import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import { meshLeaderboardPanel } from "../index";
import type { PanelContext } from "../index";

afterEach(cleanup);

/** Render the panel for a source split of `rows` (mesh, source) rows. */
function renderPanel(rows: number) {
  const sources = Array.from({ length: rows }, (_, i) => ({
    mesh: `mesh-${i}`,
    source: "mouse",
    count: 1,
  }));
  render(
    <>{meshLeaderboardPanel.render({ data: { sources, trend: [] }, ctx: {} as PanelContext })}</>,
  );
}

describe("part-popularity leaderboard", () => {
  it("says so when the source split filled its row cap", () => {
    renderPanel(1000);
    expect(screen.getByText(/totals and ranks may be off/)).toBeTruthy();
  });

  it("shows no note when the source split is complete", () => {
    renderPanel(999);
    expect(screen.getByText("mesh-0")).toBeTruthy();
    expect(screen.queryByText(/totals and ranks may be off/)).toBeNull();
  });
});
