import { getDailySlots, localDateKey, nextDateKey, zonedInstant } from "./posting-slot.mjs";

const COUNTED = ["scheduled", "processing", "published", "uncertain"];
const VISIBLE = ["scheduled", "processing", "published", "uncertain", "failed"];

/**
 * A link to a published post. Facebook and YouTube IDs link to the post itself;
 * Instagram's API ID is not a public link, so it opens the account's profile.
 */
export function postLink({ platform, platformPostId, accountName }) {
  if (platform === "instagram") {
    const username = String(accountName ?? "").trim().replace(/^@/, "");
    return /^[A-Za-z0-9._]{1,30}$/.test(username) ? `https://www.instagram.com/${username}/` : null;
  }
  const id = String(platformPostId ?? "").trim();
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  if (platform === "youtube") return `https://www.youtube.com/watch?v=${id}`;
  if (platform === "facebook") return id.includes("_") ? `https://www.facebook.com/${id}` : `https://www.facebook.com/watch/?v=${id}`;
  return null;
}

/** Whole days of posting left in a folder for one account at its current pace. */
export function daysOfContentLeft({ totalItems, posted, scheduled, dailyPosts }) {
  const remaining = Math.max(0, totalItems - posted - scheduled);
  return { remaining, days: dailyPosts > 0 ? Math.floor(remaining / dailyPosts) : null };
}

/**
 * Today's posts for every enabled folder/account pair, in time order:
 * - deliveries already booked today (posted, scheduled, posting, failed,
 *   needs checking, or skipped because the timer missed them), and
 * - "planned" slots later today that the scheduler has not booked yet
 *   (it books each about an hour ahead), up to the day's remaining posts.
 * "Today" is each pair's own timezone.
 */
export function buildTodaySchedule({ settings, deliveries, now, graceMinutes = 30 }) {
  const entries = [];
  const earliest = now.getTime() - graceMinutes * 60 * 1000;

  for (const setting of settings) {
    if (!setting.enabled) continue;
    const dateKey = localDateKey(now, setting.timezone);
    const start = zonedInstant(dateKey, "00:00", setting.timezone).getTime();
    const end = zonedInstant(nextDateKey(dateKey), "00:00", setting.timezone).getTime();
    const mine = deliveries.filter((row) => row.category_id === setting.category_id
      && row.social_account_id === setting.social_account_id
      && new Date(row.scheduled_at).getTime() >= start
      && new Date(row.scheduled_at).getTime() < end);

    for (const row of mine) {
      const skipped = row.status === "cancelled" && Boolean(row.last_error);
      if (!VISIBLE.includes(row.status) && !skipped) continue;
      entries.push({
        key: `d:${row.id}`, at: new Date(row.scheduled_at).toISOString(), settingId: setting.id,
        deliveryId: row.id, state: skipped ? "skipped" : row.status,
      });
    }

    const counted = mine.filter((row) => COUNTED.includes(row.status));
    const remaining = Math.max(0, setting.daily_posts - counted.length);
    if (setting.exhausted_at || remaining === 0) continue;

    const taken = new Map();
    for (const row of counted) {
      const ms = new Date(row.scheduled_at).getTime();
      taken.set(ms, (taken.get(ms) ?? 0) + 1);
    }
    let added = 0;
    const slots = getDailySlots({
      dateKey, startTime: setting.posting_time, endTime: setting.window_end_time,
      count: setting.daily_posts, timezone: setting.timezone,
    });
    for (const slot of slots) {
      if (added >= remaining) break;
      const ms = slot.getTime();
      const used = taken.get(ms) ?? 0;
      if (used > 0) { taken.set(ms, used - 1); continue; }
      if (ms < earliest) continue;
      entries.push({ key: `p:${setting.id}:${ms}`, at: slot.toISOString(), settingId: setting.id, deliveryId: null, state: "planned" });
      added++;
    }
  }

  return entries.sort((a, b) => a.at.localeCompare(b.at) || a.key.localeCompare(b.key));
}
