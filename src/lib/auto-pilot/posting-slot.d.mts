export type PostingSlot = {
  dateKey: string;
  scheduledAt: Date;
  isNextDay: boolean;
};

export function localDateKey(date: Date, timezone: string): string;
export function zonedInstant(dateKey: string, time: string, timezone: string): Date;
export function getPostingSlot(args: {
  now: Date;
  postingTime: string;
  timezone: string;
  graceMinutes?: number;
}): PostingSlot | null;
