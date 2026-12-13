export type StatsRow = {
  captured_on: string;
  followers: number | null;
  views: number | null;
  media_count: number | null;
  updated_at: string;
};

export type Growth = {
  followers: number | null;
  updatedAt: string | null;
  views: number | null;
  mediaCount: number | null;
  change1d: number | null;
  change7d: number | null;
  change30d: number | null;
  trackingSince: string | null;
  changeSinceStart: number | null;
  history: Array<{ date: string; followers: number }>;
};

export function summarizeGrowth(args: { rows: StatsRow[]; today: string; historyDays?: number }): Growth;
