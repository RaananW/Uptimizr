import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test } from "@playwright/test";

import { godotEditorPath } from "../../../scripts/godot-common.mjs";
import { API_KEY, COLLECTOR_URL, PROJECT_ID } from "./constants.js";
import { readSessionEvents } from "./helpers/capture.js";

/**
 * A native client, with no browser and no Uptimizr package: `examples/godot-native-client`
 * run by the Godot binary itself. It keeps the code behind the docs page "Write your own
 * client" working, and checks the values it sends against the scene file, because the
 * collector accepts mirrored coordinates without complaint.
 *
 * Skips without the Godot editor (`pnpm godot:fetch` installs it). CI's `godot-export-e2e`
 * job sets `GODOT_E2E_REQUIRED=1` to turn that into a failure.
 */

const PROJECT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../../godot-native-client");

/** Godot resolves `localhost` to `::1`, and the harness's collector listens on 127.0.0.1. */
const ENDPOINT = COLLECTOR_URL.replace("localhost", "127.0.0.1");

const godot = findGodot();
if (!godot && process.env.GODOT_E2E_REQUIRED === "1") {
  throw new Error("GODOT_E2E_REQUIRED=1 but Godot isn't installed: run 'pnpm godot:fetch'");
}
test.skip(!godot, "Godot isn't installed: run 'pnpm godot:fetch'");

/** Godot positions from `main.tscn`, with Z negated: the wire frame. */
const CAMERA = [1, 2, -7] as const;
const CRATE = [1.5, 0.5, 3] as const;
const ORB = [-2.5, 1, -2] as const;

interface NativeEvent {
  type: string;
  ts: number;
  position?: number[];
  direction?: number[];
  fov?: number;
  screen?: number[];
  hitMesh?: string;
  hitPoint?: number[];
  mesh?: string;
  point?: number[];
  name?: string;
  connector?: { name?: string; worldFrame?: string };
}

test("a native Godot game records a session with its own client", async ({ request }) => {
  test.setTimeout(120_000);
  const before = await sessionIds();
  const { code, output } = await runDemo();
  expect(code, output).toBe(0);
  expect(output, "no script errors and no refused batch").not.toMatch(/ERROR|\[Uptimizr\]/);

  const added = [...(await sessionIds())].filter((id) => !before.has(id));
  expect(added).toHaveLength(1);
  const events = (await readSessionEvents(request, added[0]!)) as unknown as NativeEvent[];

  expect(events[0]?.type).toBe("session_start");
  expect(events[0]?.connector).toMatchObject({ name: "godot-native", worldFrame: "canonical" });
  // The last batch is sent while the game quits.
  expect(events.at(-1)?.type).toBe("session_end");
  expect(events.find((e) => e.type === "frame_perf")?.position).toHaveLength(3);
  expect(events.some((e) => e.type === "custom" && e.name === "level_complete")).toBe(true);

  const poses = events.filter((e) => e.type === "camera_sample");
  expect(poses.length).toBeGreaterThan(10);
  poses[0]!.position!.forEach((v, i) => expect(v).toBeCloseTo(CAMERA[i]!, 3));
  // Godot's default is 75 degrees. The wire format wants radians.
  expect(poses[0]!.fov).toBeCloseTo((75 * Math.PI) / 180, 3);
  // The demo ends looking 2 m left of the crate and 0.5 m above it.
  const aim = [CRATE[0] - 2 - CAMERA[0], CRATE[1] + 0.5 - CAMERA[1], CRATE[2] - CAMERA[2]];
  const length = Math.hypot(...aim);
  poses.at(-1)!.direction!.forEach((v, i) => expect(v).toBeCloseTo(aim[i]! / length, 2));

  const clicks = events.filter((e) => e.type === "pointer_click");
  expect(clicks.map((c) => c.hitMesh)).toEqual(["Crate", "Orb", "Crate"]);
  // Both objects are 1 m wide, so a hit is within 0.9 m of the centre. Mirrored, it's metres away.
  clicks.forEach((click, i) => {
    const centre = i === 1 ? ORB : CRATE;
    const distance = Math.hypot(...click.hitPoint!.map((v, axis) => v - centre[axis]!));
    expect(distance).toBeLessThan(0.9);
  });
  const picks = events.filter((e) => e.type === "mesh_interaction");
  expect(picks.map((p) => p.mesh)).toEqual(["Crate", "Orb", "Crate"]);
  expect(picks.map((p) => p.point)).toEqual(clicks.map((c) => c.hitPoint));
  // The first click is right of and below the middle of the screen, the second left and above.
  expect(clicks[0]!.screen![0]).toBeGreaterThan(0.5);
  expect(clicks[0]!.screen![1]).toBeGreaterThan(0.5);
  expect(clicks[1]!.screen![0]).toBeLessThan(0.5);
  expect(clicks[1]!.screen![1]).toBeLessThan(0.5);

  async function sessionIds(): Promise<Set<string>> {
    const res = await request.get(`${COLLECTOR_URL}/api/v1/sessions?limit=1000`, {
      headers: { "x-api-key": API_KEY },
    });
    expect(res.ok()).toBeTruthy();
    return new Set(((await res.json()) as { session_id: string }[]).map((s) => s.session_id));
  }
});

function findGodot(): string | undefined {
  try {
    const path = godotEditorPath();
    return existsSync(path) ? path : undefined;
  } catch {
    return undefined; // macOS without GODOT_BIN
  }
}

function runDemo(): Promise<{ code: number | null; output: string }> {
  return new Promise((done, fail) => {
    const args = ["--headless", "--path", PROJECT_DIR, "--"];
    args.push(`--endpoint=${ENDPOINT}`, `--project=${PROJECT_ID}`, "--demo");
    const child = spawn(godot!, args, { timeout: 60_000 });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
    child.on("error", fail);
    child.on("close", (code) => done({ code, output }));
  });
}
