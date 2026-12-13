import test from "node:test";
import assert from "node:assert/strict";
import { getDailySlots, nextSlotAfter, openSlots } from "./posting-slot.mjs";

const iso = (dates) => dates.map((date) => date.toISOString());

test("spreads posts evenly from the start to the end of the window", () => {
  const slots = getDailySlots({
    dateKey: "2026-12-13", startTime: "08:00", endTime: "22:00", count: 5, timezone: "Africa/Lagos",
  });
  // Lagos is UTC+1: 08:00, 11:30, 15:00, 18:30, 22:00 local.
  assert.deepEqual(iso(slots), [
    "2026-12-13T07:00:00.000Z", "2026-12-13T10:30:00.000Z", "2026-12-13T14:00:00.000Z",
    "2026-12-13T17:30:00.000Z", "2026-12-13T21:00:00.000Z",
  ]);
});

test("one post a day goes out at the start time", () => {
  const slots = getDailySlots({
    dateKey: "2026-12-13", startTime: "09:30:00", endTime: "22:00:00", count: 1, timezone: "Africa/Lagos",
  });
  assert.deepEqual(iso(slots), ["2026-12-13T08:30:00.000Z"]);
});

test("rounds uneven gaps to the minute", () => {
  const slots = getDailySlots({
    dateKey: "2026-12-13", startTime: "08:00", endTime: "09:00", count: 4, timezone: "UTC",
  });
  assert.deepEqual(iso(slots), [
    "2026-12-13T08:00:00.000Z", "2026-12-13T08:20:00.000Z", "2026-12-13T08:40:00.000Z", "2026-12-13T09:00:00.000Z",
  ]);
});

test("handles a daylight-saving change inside the window", () => {
  // New York springs forward at 02:00 on 2026-03-08; 3 posts from 00:00 to 12:00 local.
  const slots = getDailySlots({
    dateKey: "2026-03-08", startTime: "00:00", endTime: "12:00", count: 3, timezone: "America/New_York",
  });
  assert.equal(slots[0].toISOString(), "2026-03-08T05:00:00.000Z");
  assert.equal(slots[2].toISOString(), "2026-03-08T16:00:00.000Z");
});

const slots = getDailySlots({
  dateKey: "2026-12-13", startTime: "08:00", endTime: "22:00", count: 5, timezone: "Africa/Lagos",
});

test("creates only slots within the next hour", () => {
  const open = openSlots({ slots, existingTimes: [], remaining: 5, now: new Date("2026-12-13T06:10:00.000Z") });
  assert.deepEqual(iso(open), ["2026-12-13T07:00:00.000Z"]);
});

test("a run up to 30 minutes late still fills the slot", () => {
  const open = openSlots({ slots, existingTimes: [], remaining: 5, now: new Date("2026-12-13T07:25:00.000Z") });
  assert.deepEqual(iso(open), ["2026-12-13T07:00:00.000Z"]);
});

test("a slot missed by more than 30 minutes is skipped, not posted late", () => {
  const open = openSlots({ slots, existingTimes: [], remaining: 5, now: new Date("2026-12-13T09:45:00.000Z") });
  assert.deepEqual(iso(open), ["2026-12-13T10:30:00.000Z"]);
});

test("slots that already have a delivery are not filled twice", () => {
  const open = openSlots({
    slots, existingTimes: ["2026-12-13T10:30:00.000Z"], remaining: 4, now: new Date("2026-12-13T10:00:00.000Z"),
  });
  assert.deepEqual(iso(open), []);
});

test("never schedules more than today's remaining quota", () => {
  const open = openSlots({
    slots, existingTimes: [], remaining: 1, now: new Date("2026-12-13T07:00:00.000Z"), horizonMinutes: 24 * 60,
  });
  assert.equal(open.length, 1);
});

test("next slot rolls over to tomorrow after the last post of the day", () => {
  const next = nextSlotAfter({
    now: new Date("2026-12-31T22:00:00.000Z"), startTime: "08:00", endTime: "22:00", count: 5, timezone: "Africa/Lagos",
  });
  assert.equal(next?.toISOString(), "2027-01-01T07:00:00.000Z");
});
