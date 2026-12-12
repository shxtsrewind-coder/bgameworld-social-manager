import test from "node:test";
import assert from "node:assert/strict";
import { getPostingSlot } from "./posting-slot.mjs";

test("does not prepare today's batch before the configured posting time", () => {
  const result = getPostingSlot({
    now: new Date("2026-12-12T06:59:00.000Z"),
    postingTime: "08:00:00",
    timezone: "Africa/Lagos",
  });
  assert.equal(result, null);
});

test("uses today's slot when the scheduler runs within the 30-minute grace window", () => {
  const result = getPostingSlot({
    now: new Date("2026-12-12T07:20:00.000Z"),
    postingTime: "08:00:00",
    timezone: "Africa/Lagos",
  });
  assert.ok(result);
  assert.equal(result.dateKey, "2026-12-12");
  assert.equal(result.scheduledAt.toISOString(), "2026-12-12T07:00:00.000Z");
  assert.equal(result.isNextDay, false);
});

test("prepares the next day's slot when a run starts long after posting time", () => {
  const result = getPostingSlot({
    now: new Date("2026-12-12T11:43:00.000Z"),
    postingTime: "08:00:00",
    timezone: "Africa/Lagos",
  });
  assert.ok(result);
  assert.equal(result.dateKey, "2026-12-13");
  assert.equal(result.scheduledAt.toISOString(), "2026-12-13T07:00:00.000Z");
  assert.equal(result.isNextDay, true);
});

test("handles month and year rollover for a delayed posting slot", () => {
  const result = getPostingSlot({
    now: new Date("2026-12-31T12:00:00.000Z"),
    postingTime: "08:00:00",
    timezone: "Africa/Lagos",
  });
  assert.ok(result);
  assert.equal(result.dateKey, "2027-01-01");
  assert.equal(result.scheduledAt.toISOString(), "2027-01-01T07:00:00.000Z");
});

test("handles timezone conversion with daylight-saving transitions", () => {
  const result = getPostingSlot({
    now: new Date("2026-03-08T14:05:00.000Z"),
    postingTime: "08:00:00",
    timezone: "America/New_York",
  });
  assert.ok(result);
  assert.equal(result.dateKey, "2026-03-08");
  assert.equal(result.scheduledAt.toISOString(), "2026-03-08T12:00:00.000Z");
});
