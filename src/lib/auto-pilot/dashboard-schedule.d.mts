export type ScheduleSetting = {
  id: string;
  category_id: string;
  social_account_id: string;
  daily_posts: number;
  posting_time: string;
  window_end_time: string;
  timezone: string;
  enabled: boolean;
  exhausted_at: string | null;
};

export type ScheduleDelivery = {
  id: string;
  category_id: string;
  social_account_id: string;
  scheduled_at: string;
  status: string;
  last_error: string | null;
};

export type ScheduleEntry = {
  key: string;
  at: string;
  settingId: string;
  deliveryId: string | null;
  state: "planned" | "scheduled" | "processing" | "published" | "uncertain" | "failed" | "skipped";
};

export function postLink(args: { platform: string; platformPostId: string | null; accountName: string | null }): string | null;
export function daysOfContentLeft(args: { totalItems: number; posted: number; scheduled: number; dailyPosts: number }): { remaining: number; days: number | null };
export function buildTodaySchedule(args: {
  settings: ScheduleSetting[];
  deliveries: ScheduleDelivery[];
  now: Date;
  graceMinutes?: number;
}): ScheduleEntry[];
