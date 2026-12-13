export function localDateKey(date, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function zonedInstant(dateKey, time, timezone) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const [hour, minute] = time.slice(0, 5).split(":").map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let guess = target;

  for (let i = 0; i < 4; i++) {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(guess));
    const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const represented = Date.UTC(
      Number(values.year),
      Number(values.month) - 1,
      Number(values.day),
      Number(values.hour),
      Number(values.minute),
      Number(values.second),
    );
    guess += target - represented;
  }

  return new Date(guess);
}

export function nextDateKey(dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

const MINUTE = 60 * 1000;

/**
 * The posting times for one local day: `count` posts spread evenly from
 * startTime to endTime (inclusive), rounded to the minute. One post goes out
 * at startTime. If the window is empty, every post uses startTime.
 */
export function getDailySlots({ dateKey, startTime, endTime, count, timezone }) {
  const total = Math.max(0, Math.floor(count));
  if (total === 0) return [];
  const start = zonedInstant(dateKey, startTime, timezone).getTime();
  const end = zonedInstant(dateKey, endTime, timezone).getTime();
  if (total === 1 || end <= start) return Array.from({ length: total }, () => new Date(start));
  const step = (end - start) / (total - 1);
  return Array.from({ length: total }, (_, index) =>
    new Date(Math.round((start + index * step) / MINUTE) * MINUTE));
}

/**
 * Which of today's slots still need a delivery.
 * - Slots that already have a delivery at exactly that time are taken.
 * - Slots more than graceMinutes in the past are skipped (never posted late).
 * - Slots more than horizonMinutes ahead are left for a later run.
 * - At most `remaining` slots are returned (today's quota minus deliveries so far).
 */
export function openSlots({ slots, existingTimes, remaining, now, graceMinutes = 30, horizonMinutes = 60 }) {
  if (remaining <= 0) return [];
  const taken = new Map();
  for (const time of existingTimes) {
    const ms = new Date(time).getTime();
    taken.set(ms, (taken.get(ms) ?? 0) + 1);
  }
  const earliest = now.getTime() - graceMinutes * MINUTE;
  const latest = now.getTime() + horizonMinutes * MINUTE;
  const open = [];
  for (const slot of slots) {
    const ms = slot.getTime();
    const used = taken.get(ms) ?? 0;
    if (used > 0) { taken.set(ms, used - 1); continue; }
    if (ms < earliest || ms > latest) continue;
    open.push(slot);
  }
  return open.slice(0, remaining);
}

/** The next slot at or after `now`, looking at today and then tomorrow. */
export function nextSlotAfter({ now, startTime, endTime, count, timezone }) {
  let dateKey = localDateKey(now, timezone);
  for (let day = 0; day < 2; day++) {
    const upcoming = getDailySlots({ dateKey, startTime, endTime, count, timezone })
      .find((slot) => slot.getTime() >= now.getTime());
    if (upcoming) return upcoming;
    dateKey = nextDateKey(dateKey);
  }
  return null;
}
