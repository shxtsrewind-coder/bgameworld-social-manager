import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { localDateKey } from "@/lib/auto-pilot/posting-slot.mjs";
import { getValidAccessToken } from "@/lib/youtube/publish-content";

const GRAPH_API = "https://graph.facebook.com/v27.0";
const STATS_TIMEZONE = "Africa/Lagos";

type Account = { id: string; user_id: string; platform: string; platform_account_id: string | null; account_name: string | null };
type Counts = { followers: number | null; views: number | null; media_count: number | null };

export type StatsRefreshSummary = { checked: number; refreshed: number; errors: string[] };

function toCount(value: unknown): number | null {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
}

async function getJson(url: URL | string, token: string): Promise<Record<string, unknown>> {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const message = (body.error as { message?: string } | undefined)?.message;
    throw new Error(message ? message.slice(0, 200) : `HTTP ${response.status}`);
  }
  return body;
}

async function facebookCounts(pageId: string, pageToken: string): Promise<Counts> {
  const url = new URL(`${GRAPH_API}/${encodeURIComponent(pageId)}`);
  url.searchParams.set("fields", "followers_count,fan_count");
  const body = await getJson(url, pageToken);
  return { followers: toCount(body.followers_count) ?? toCount(body.fan_count), views: null, media_count: null };
}

async function instagramCounts(igUserId: string, token: string): Promise<Counts> {
  const url = new URL(`${GRAPH_API}/${encodeURIComponent(igUserId)}`);
  url.searchParams.set("fields", "followers_count,media_count");
  const body = await getJson(url, token);
  return { followers: toCount(body.followers_count), views: null, media_count: toCount(body.media_count) };
}

async function youtubeCounts(userId: string, channelId: string): Promise<Counts> {
  const token = await getValidAccessToken(userId, channelId);
  const url = new URL("https://www.googleapis.com/youtube/v3/channels");
  url.searchParams.set("part", "statistics");
  url.searchParams.set("id", channelId);
  const body = await getJson(url, token);
  const stats = ((body.items as Array<{ statistics?: Record<string, unknown> }> | undefined)?.[0]?.statistics) ?? null;
  if (!stats) throw new Error("YouTube returned no statistics for this channel.");
  return {
    followers: stats.hiddenSubscriberCount === true ? null : toCount(stats.subscriberCount),
    views: toCount(stats.viewCount),
    media_count: toCount(stats.videoCount),
  };
}

/**
 * Saves today's follower/subscriber counts for every connected account whose
 * numbers are older than `maxAgeMinutes`. One failing account never blocks the
 * others; failures are returned for the run log and the dashboard.
 */
export async function refreshAccountStats({
  supabase,
  now = new Date(),
  maxAgeMinutes = 60,
}: {
  supabase: SupabaseClient;
  now?: Date;
  maxAgeMinutes?: number;
}): Promise<StatsRefreshSummary> {
  const summary: StatsRefreshSummary = { checked: 0, refreshed: 0, errors: [] };
  const today = localDateKey(now, STATS_TIMEZONE);

  const [{ data: accounts, error: accountError }, { data: fresh, error: freshError }] = await Promise.all([
    supabase.from("social_accounts").select("id,user_id,platform,platform_account_id,account_name")
      .eq("is_connected", true).in("platform", ["facebook", "instagram", "youtube"]),
    supabase.from("social_account_stats").select("social_account_id")
      .eq("captured_on", today)
      .gte("updated_at", new Date(now.getTime() - maxAgeMinutes * 60000).toISOString()),
  ]);
  if (accountError) throw new Error(`Could not load accounts for stats: ${accountError.message}`);
  if (freshError) throw new Error(`Could not load saved stats: ${freshError.message}`);

  const freshIds = new Set((fresh ?? []).map((row) => row.social_account_id as string));
  const due = ((accounts ?? []) as Account[]).filter((account) => account.platform_account_id && !freshIds.has(account.id));
  summary.checked = due.length;
  if (!due.length) return summary;

  const metaToken = process.env.META_SYSTEM_USER_ACCESS_TOKEN;
  let pageTokens: Map<string, string> | null = null;
  const facebookPageToken = async (pageId: string) => {
    if (!metaToken) throw new Error("Meta access is not configured on the server.");
    if (!pageTokens) {
      const body = await getJson(`${GRAPH_API}/me/accounts?fields=id,access_token&limit=100`, metaToken);
      pageTokens = new Map(((body.data as Array<{ id: string; access_token?: string }> | undefined) ?? [])
        .filter((page) => page.access_token).map((page) => [page.id, page.access_token as string]));
    }
    const token = pageTokens.get(pageId);
    if (!token) throw new Error("This Page's access token is not available to the app.");
    return token;
  };

  for (const account of due) {
    const label = `${account.platform} ${account.account_name ?? account.id}`.trim();
    try {
      const pageId = account.platform_account_id as string;
      let counts: Counts;
      if (account.platform === "facebook") counts = await facebookCounts(pageId, await facebookPageToken(pageId));
      else if (account.platform === "instagram") {
        if (!metaToken) throw new Error("Meta access is not configured on the server.");
        counts = await instagramCounts(pageId, metaToken);
      } else counts = await youtubeCounts(account.user_id, pageId);

      const { error } = await supabase.from("social_account_stats").upsert({
        social_account_id: account.id, user_id: account.user_id, captured_on: today,
        ...counts, updated_at: now.toISOString(),
      }, { onConflict: "social_account_id,captured_on" });
      if (error) throw new Error(`could not save: ${error.message}`);
      summary.refreshed++;
    } catch (error) {
      summary.errors.push(`${label}: ${error instanceof Error ? error.message : "unknown error"}`.slice(0, 300));
    }
  }
  return summary;
}
