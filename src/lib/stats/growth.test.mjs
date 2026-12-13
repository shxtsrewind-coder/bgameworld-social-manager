import test from "node:test";
import assert from "node:assert/strict";
import { summarizeGrowth } from "./growth.mjs";

const row = (captured_on, followers, extra = {}) => ({ captured_on, followers, views: null, media_count: null, updated_at: `${captured_on}T12:00:00Z`, ...extra });

test("first day: shows the count, no changes yet", () => {
  const growth = summarizeGrowth({ rows: [row("2026-12-13", 1200)], today: "2026-12-13" });
  assert.equal(growth.followers, 1200);
  assert.equal(growth.change1d, null);
  assert.equal(growth.change7d, null);
  assert.equal(growth.trackingSince, "2026-12-13");
  assert.equal(growth.changeSinceStart, null);
});

test("compares with yesterday, a week ago and a month ago", () => {
  const rows = [row("2026-11-10", 900), row("2026-11-13", 950), row("2026-12-06", 1100), row("2026-12-12", 1180), row("2026-12-13", 1200)];
  const growth = summarizeGrowth({ rows, today: "2026-12-13" });
  assert.equal(growth.change1d, 20);
  assert.equal(growth.change7d, 100);
  assert.equal(growth.change30d, 250);
  assert.equal(growth.changeSinceStart, 300);
});

test("uses the nearest earlier day when a day is missing", () => {
  const rows = [row("2026-12-04", 1000), row("2026-12-11", 1150), row("2026-12-13", 1200)];
  const growth = summarizeGrowth({ rows, today: "2026-12-13" });
  assert.equal(growth.change1d, 50);
  assert.equal(growth.change7d, 200);
});

test("never compares the latest count with itself when today's refresh is missing", () => {
  const growth = summarizeGrowth({ rows: [row("2026-12-11", 1150), row("2026-12-12", 1180)], today: "2026-12-13" });
  assert.equal(growth.followers, 1180);
  assert.equal(growth.change1d, 30);
});

test("losses are negative", () => {
  const growth = summarizeGrowth({ rows: [row("2026-12-12", 500), row("2026-12-13", 497)], today: "2026-12-13" });
  assert.equal(growth.change1d, -3);
});

test("hidden subscriber counts keep views and video counts", () => {
  const growth = summarizeGrowth({ rows: [row("2026-12-13", null, { views: 5400, media_count: 31 })], today: "2026-12-13" });
  assert.equal(growth.followers, null);
  assert.equal(growth.views, 5400);
  assert.equal(growth.mediaCount, 31);
});

test("history covers the last 30 days only", () => {
  const rows = [row("2026-11-01", 800), row("2026-11-14", 900), row("2026-12-13", 1000)];
  const growth = summarizeGrowth({ rows, today: "2026-12-13" });
  assert.deepEqual(growth.history.map((point) => point.date), ["2026-11-14", "2026-12-13"]);
});
