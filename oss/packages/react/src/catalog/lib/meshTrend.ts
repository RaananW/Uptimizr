import type { CollectorApi, MeshTrendPoint, QueryParams } from "../../api";
import { pickInterval } from "../../filters";

/** Buckets to aim for across the range: enough for a sparkline to have a shape. */
const TREND_BUCKETS = 24;

/**
 * Rows per request. Older collectors answer a larger `limit` on this route with a
 * 400, so the panel stays at what every version accepts and reads more pages.
 */
export const TREND_PAGE_ROWS = 1000;

/** Pages to read before giving up, which bounds a project with thousands of meshes. */
export const TREND_MAX_PAGES = 10;

/**
 * Bucket width in seconds for the active range. An "all time" range has no lower
 * bound, so its first bucket is read from the collector (rows come oldest first).
 * `null` means that range holds no interactions at all.
 */
async function trendInterval(api: CollectorApi, params: QueryParams): Promise<number | null> {
  const until = params.until ?? Date.now();
  let since = params.since;
  if (since == null) {
    const [oldest] = await api.topMeshesTrend({ ...params, limit: 1 });
    if (!oldest) return null;
    since = oldest.bucket;
  }
  return pickInterval(until - since, TREND_BUCKETS);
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
 * A trend too large for {@link TREND_MAX_PAGES} comes back empty: the leaderboard
 * then shows no trend, which is better than a wrong one.
 */
export async function loadMeshTrend(
  api: CollectorApi,
  params: QueryParams,
  signal?: AbortSignal,
): Promise<MeshTrendPoint[]> {
  const interval = await trendInterval(api, params);
  if (interval == null) return [];

  const points: MeshTrendPoint[] = [];
  let since = params.since;
  for (let page = 0; page < TREND_MAX_PAGES && !signal?.aborted; page++) {
    const rows = await api.topMeshesTrend({ ...params, since, interval, limit: TREND_PAGE_ROWS });
    if (rows.length < TREND_PAGE_ROWS) return points.concat(rows);

    const lastBucket = rows[rows.length - 1]!.bucket;
    const complete = rows.filter((row) => row.bucket < lastBucket);
    // One bucket alone fills a page, so the next page would start at the same place.
    if (complete.length === 0) return [];
    points.push(...complete);
    since = lastBucket;
  }
  return [];
}
