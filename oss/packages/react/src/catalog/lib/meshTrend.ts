import type { CollectorApi, MeshTrendPoint, QueryParams } from "../../api";
import { pickInterval } from "../../filters";

/**
 * Rows per request. Older collectors answer a larger `limit` on this route with a
 * 400, so the panel stays at what every version accepts and reads more pages.
 */
export const TREND_PAGE_ROWS = 1000;

/**
 * How finely to cut the range, best first, and how many pages each may take. A
 * scene with too many meshes for the fine buckets gets the coarse ones.
 */
const RESOLUTIONS = [
  { buckets: 24, maxPages: 5 },
  { buckets: 8, maxPages: 10 },
] as const;

const DAY_SECONDS = 86_400;
const WEEK_SECONDS = 604_800;

/**
 * The bucket width at each of {@link RESOLUTIONS}, in seconds.
 *
 * `pickInterval` goes from a day straight to a week. For a range of 8 to 24 days,
 * that makes the coarse buckets so wide that often fewer than two whole ones fit,
 * which leaves nothing to compare. Those ranges get buckets of a few days instead.
 */
function bucketSeconds(spanMs: number): number[] {
  const widths = RESOLUTIONS.map(({ buckets }) => pickInterval(spanMs, buckets));
  const [fine, coarse] = widths as [number, number];
  if (fine === WEEK_SECONDS || coarse !== WEEK_SECONDS) return widths;
  const days = Math.ceil(spanMs / RESOLUTIONS[1].buckets / 1000 / DAY_SECONDS);
  return [fine, days * DAY_SECONDS];
}

/** Width of the bucket that finds the oldest interaction of an "all time" range. */
const PROBE_SECONDS = 3600;

/** The period a trend covers and how it is cut, in epoch milliseconds. */
export interface MeshTrendWindow {
  since: number;
  until: number;
  intervalMs: number;
}

/** A trend's rows, with the window needed to compare its buckets. */
export interface MeshTrend {
  points: MeshTrendPoint[];
  /** Missing when there is no trend to compare. */
  window?: MeshTrendWindow;
}

/**
 * Read every (mesh, bucket) row at one interval, or `null` if that takes more than
 * `maxPages`. With `giveUpEarly` it stops as soon as the pages so far suggest that
 * the rest won't fit.
 */
async function readPages(
  api: CollectorApi,
  params: QueryParams,
  opts: { interval: number; until: number; maxPages: number; giveUpEarly: boolean },
  signal?: AbortSignal,
): Promise<MeshTrendPoint[] | null> {
  const points: MeshTrendPoint[] = [];
  let since = params.since;
  for (let page = 1; page <= opts.maxPages && !signal?.aborted; page++) {
    const rows = await api.topMeshesTrend(
      { ...params, since, interval: opts.interval, limit: TREND_PAGE_ROWS },
      { signal },
    );
    if (rows.length < TREND_PAGE_ROWS) return points.concat(rows);

    const lastBucket = rows[rows.length - 1]!.bucket;
    const complete = rows.filter((row) => row.bucket < lastBucket);
    // One bucket alone fills a page, so the next page would start at the same place.
    if (complete.length === 0) return null;
    points.push(...complete);
    since = lastBucket;

    if (opts.giveUpEarly) {
      const bucketsRead = new Set(complete.map((row) => row.bucket)).size;
      const bucketsLeft = (opts.until - lastBucket) / (opts.interval * 1000);
      if (bucketsLeft / bucketsRead > opts.maxPages - page) return null;
    }
  }
  return null;
}

/**
 * Read the whole per-(mesh, bucket) trend for the range.
 *
 * The route returns the oldest buckets first and cuts the rest at `limit`, so a
 * single capped read of a scene with many meshes would lose the *newest* buckets
 * and show every mesh as falling. This reads on from the last bucket of each full
 * page instead. That bucket may itself be cut, so its rows are dropped and read
 * again with the next page.
 *
 * A trend that is too large even in coarse buckets comes back empty: the
 * leaderboard then shows no trend, which is better than a wrong one.
 */
export async function loadMeshTrend(
  api: CollectorApi,
  params: QueryParams,
  signal?: AbortSignal,
): Promise<MeshTrend> {
  const now = Date.now();
  // A custom range can end in the future, where there is nothing to compare yet.
  const until = Math.min(params.until ?? now, now);
  let start = params.since;
  let since = params.since;
  if (start == null || since == null) {
    // "All time" has no lower bound, so size the buckets by the oldest one.
    const probe = { ...params, interval: PROBE_SECONDS, limit: 1 };
    const [oldest] = await api.topMeshesTrend(probe, { signal });
    if (!oldest) return { points: [] };
    start = oldest.bucket;
    // Activity began somewhere inside that bucket, so compare only from its end.
    since = oldest.bucket + PROBE_SECONDS * 1000;
  }

  const widths = bucketSeconds(until - start);
  for (const [i, { maxPages }] of RESOLUTIONS.entries()) {
    const interval = widths[i]!;
    // Long ranges get the widest bucket at every resolution: read that only once.
    if (widths[i + 1] === interval) continue;
    const giveUpEarly = i + 1 < widths.length;
    const points = await readPages(api, params, { interval, until, maxPages, giveUpEarly }, signal);
    if (points) return { points, window: { since, until, intervalMs: interval * 1000 } };
    if (signal?.aborted) break;
  }
  return { points: [] };
}
