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

function nextDateKey(dateKey) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const next = new Date(Date.UTC(year, month - 1, day + 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-${String(next.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Select the current local posting slot.
 * A run may catch up within graceMinutes after posting time. Later runs prepare
 * the next local day's batch so a missed morning never becomes an evening post.
 * Returns null before the current day's posting time.
 */
export function getPostingSlot({ now, postingTime, timezone, graceMinutes = 30 }) {
  const todayKey = localDateKey(now, timezone);
  const todaySlot = zonedInstant(todayKey, postingTime, timezone);
  if (now.getTime() < todaySlot.getTime()) return null;

  const lateByMs = now.getTime() - todaySlot.getTime();
  if (lateByMs <= graceMinutes * 60 * 1000) {
    return { dateKey: todayKey, scheduledAt: todaySlot, isNextDay: false };
  }

  const dateKey = nextDateKey(todayKey);
  return {
    dateKey,
    scheduledAt: zonedInstant(dateKey, postingTime, timezone),
    isNextDay: true,
  };
}
