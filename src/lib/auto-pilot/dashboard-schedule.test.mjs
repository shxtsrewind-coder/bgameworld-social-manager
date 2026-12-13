import test from "node:test";
import assert from "node:assert/strict";
import { buildTodaySchedule, daysOfContentLeft, postLink } from "./dashboard-schedule.mjs";

const setting = {
  id: "s1", category_id: "c1", social_account_id: "a1", daily_posts: 3,
  posting_time: "08:00:00", window_end_time: "22:00:00", timezone: "Africa/Lagos",
  enabled: true, exhausted_at: null,
};
// Lagos slots for 3 posts: 08:00, 15:00, 22:00 local = 07:00, 14:00, 21:00 UTC.
const row = (id, at, status, extra = {}) => ({ id, category_id: "c1", social_account_id: "a1", scheduled_at: at, status, last_error: null, ...extra });
const states = (entries) => entries.map((entry) => `${entry.at.slice(11, 16)} ${entry.state}`);

test("shows posted, booked and still-planned posts for today in time order", () => {
  const entries = buildTodaySchedule({
    settings: [setting],
    deliveries: [row("d1", "2026-12-13T07:00:00.000Z", "published"), row("d2", "2026-12-13T14:00:00.000Z", "scheduled")],
    now: new Date("2026-12-13T13:10:00.000Z"),
  });
  assert.deepEqual(states(entries), ["07:00 published", "14:00 scheduled", "21:00 planned"]);
});

test("does not plan more posts than the day's quota", () => {
  const entries = buildTodaySchedule({
    settings: [setting],
    deliveries: [
      row("d1", "2026-12-13T07:00:00.000Z", "published"),
      row("d2", "2026-12-13T07:00:00.000Z", "published"),
      row("d3", "2026-12-13T07:00:00.000Z", "published"),
    ],
    now: new Date("2026-12-13T13:10:00.000Z"),
  });
  assert.deepEqual(states(entries), ["07:00 published", "07:00 published", "07:00 published"]);
});

test("missed posts show as skipped; replanned cancellations are hidden", () => {
  const entries = buildTodaySchedule({
    settings: [setting],
    deliveries: [
      row("d1", "2026-12-13T07:00:00.000Z", "cancelled", { last_error: "Missed its posting time" }),
      row("d2", "2026-12-13T14:00:00.000Z", "cancelled"),
    ],
    now: new Date("2026-12-13T13:10:00.000Z"),
  });
  assert.deepEqual(states(entries), ["07:00 skipped", "14:00 planned", "21:00 planned"]);
});

test("a used-up folder plans nothing new, and switched-off accounts are left out", () => {
  const entries = buildTodaySchedule({
    settings: [{ ...setting, exhausted_at: "2026-12-13T10:00:00.000Z" }, { ...setting, id: "s2", social_account_id: "a2", enabled: false }],
    deliveries: [],
    now: new Date("2026-12-13T05:00:00.000Z"),
  });
  assert.deepEqual(entries, []);
});

test("ignores other days and other accounts", () => {
  const entries = buildTodaySchedule({
    settings: [setting],
    deliveries: [row("d1", "2026-12-14T07:00:00.000Z", "scheduled"), { ...row("d2", "2026-12-13T14:00:00.000Z", "scheduled"), social_account_id: "other" }],
    now: new Date("2026-12-13T20:50:00.000Z"),
  });
  assert.deepEqual(states(entries), ["21:00 planned"]);
});

test("links go to the post on Facebook and YouTube, and to the profile on Instagram", () => {
  assert.equal(postLink({ platform: "facebook", platformPostId: "1368688200000001", accountName: "Beta Homes" }), "https://www.facebook.com/watch/?v=1368688200000001");
  assert.equal(postLink({ platform: "facebook", platformPostId: "143872_998877", accountName: "Beta Homes" }), "https://www.facebook.com/143872_998877");
  assert.equal(postLink({ platform: "youtube", platformPostId: "dM8XfB1eAbC", accountName: "x" }), "https://www.youtube.com/watch?v=dM8XfB1eAbC");
  assert.equal(postLink({ platform: "instagram", platformPostId: "18354723", accountName: "@mr.beanfanpage01" }), "https://www.instagram.com/mr.beanfanpage01/");
  assert.equal(postLink({ platform: "youtube", platformPostId: null, accountName: "x" }), null);
});

test("days of content left at the current pace", () => {
  assert.deepEqual(daysOfContentLeft({ totalItems: 261, posted: 5, scheduled: 1, dailyPosts: 4 }), { remaining: 255, days: 63 });
  assert.deepEqual(daysOfContentLeft({ totalItems: 10, posted: 12, scheduled: 0, dailyPosts: 2 }), { remaining: 0, days: 0 });
});
