export function localDateKey(date: Date, timezone: string): string;
export function zonedInstant(dateKey: string, time: string, timezone: string): Date;
export function nextDateKey(dateKey: string): string;
export function getDailySlots(args: {
  dateKey: string;
  startTime: string;
  endTime: string;
  count: number;
  timezone: string;
}): Date[];
export function openSlots(args: {
  slots: Date[];
  existingTimes: Array<string | Date>;
  remaining: number;
  now: Date;
  graceMinutes?: number;
  horizonMinutes?: number;
}): Date[];
export function nextSlotAfter(args: {
  now: Date;
  startTime: string;
  endTime: string;
  count: number;
  timezone: string;
}): Date | null;
