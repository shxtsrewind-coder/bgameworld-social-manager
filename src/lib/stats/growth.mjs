function shiftDay(dateKey, days) {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return date.toISOString().slice(0, 10);
}

/**
 * Growth for one account from its daily count rows ({captured_on, followers,
 * views, media_count, updated_at}). Changes compare the latest count with the
 * last saved count on or before 1, 7 and 30 days ago; null when tracking is
 * younger than that. `today` is a YYYY-MM-DD day in the stats timezone.
 */
export function summarizeGrowth({ rows, today, historyDays = 30 }) {
  const byDay = [...rows].sort((a, b) => a.captured_on.localeCompare(b.captured_on));
  const counted = byDay.filter((row) => row.followers !== null && row.followers !== undefined);
  const latestRow = byDay[byDay.length - 1] ?? null;
  const latestWith = (field) => [...byDay].reverse().find((row) => row[field] !== null && row[field] !== undefined)?.[field] ?? null;

  if (!counted.length) {
    return {
      followers: null, updatedAt: latestRow?.updated_at ?? null, views: latestWith("views"), mediaCount: latestWith("media_count"),
      change1d: null, change7d: null, change30d: null, trackingSince: latestRow?.captured_on ?? null, changeSinceStart: null, history: [],
    };
  }

  const current = counted[counted.length - 1];
  const changeSince = (days) => {
    const cutoff = shiftDay(today, -days);
    const base = [...counted].reverse().find((row) => row.captured_on <= cutoff && row.captured_on < current.captured_on);
    return base ? current.followers - base.followers : null;
  };
  const first = counted[0];
  const historyStart = shiftDay(today, -(historyDays - 1));

  return {
    followers: current.followers,
    updatedAt: latestRow.updated_at,
    views: latestWith("views"),
    mediaCount: latestWith("media_count"),
    change1d: changeSince(1),
    change7d: changeSince(7),
    change30d: changeSince(30),
    trackingSince: first.captured_on,
    changeSinceStart: first.captured_on < current.captured_on ? current.followers - first.followers : null,
    history: counted.filter((row) => row.captured_on >= historyStart).map((row) => ({ date: row.captured_on, followers: row.followers })),
  };
}
