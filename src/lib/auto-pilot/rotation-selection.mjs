export const MAX_FAILED_ATTEMPTS = 3;

const DONE_OR_RESERVED = ["published", "scheduled", "processing", "uncertain"];

/**
 * Pick the next media for one folder/account pair. Each item is posted once per
 * account: once every item is posted (or reserved), the folder is exhausted and
 * nothing new is selected until more media is added. Failed items are retried
 * until they have failed `maxFailedAttempts` times, then skipped.
 *
 * `eligible` must already be in posting order (upload order) and filtered to the
 * media types the platform accepts. Rotation numbers from the earlier
 * "start over" behaviour are respected: only the latest rotation counts.
 */
export function selectNextMedia({ eligible, history, count, maxFailedAttempts = MAX_FAILED_ATTEMPTS }) {
  const rotation = Math.max(1, ...history.map((row) => row.rotation_number));
  const current = history.filter((row) => row.rotation_number === rotation);
  const unavailable = new Set(current
    .filter((row) => DONE_OR_RESERVED.includes(row.status)
      || (row.status === "failed" && (row.attempts ?? 0) >= maxFailedAttempts))
    .map((row) => row.content_id));

  const available = eligible.filter((item) => !unavailable.has(item.id));
  const selected = available.slice(0, Math.max(0, Math.floor(count)));
  return {
    rotation,
    selected,
    // True when nothing is left to schedule after this pick.
    exhausted: available.length - selected.length === 0,
    // True when there was nothing left even before this pick.
    empty: available.length === 0,
  };
}
