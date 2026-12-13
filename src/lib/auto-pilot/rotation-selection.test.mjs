import test from "node:test";
import assert from "node:assert/strict";
import { selectNextMedia } from "./rotation-selection.mjs";

const folder = [
  { id: "v1", media_type: "video" },
  { id: "i1", media_type: "image" },
  { id: "v2", media_type: "video" },
];
const ids = (result) => result.selected.map((item) => item.id);

test("posts whatever is next in the folder, video or image", () => {
  const result = selectNextMedia({ eligible: folder, history: [], count: 2 });
  assert.deepEqual(ids(result), ["v1", "i1"]);
  assert.equal(result.exhausted, false);
});

test("each account keeps its own progress through the same folder", () => {
  const facebook = selectNextMedia({ eligible: folder, history: [{ content_id: "v1", status: "published", rotation_number: 1 }], count: 1 });
  const instagram = selectNextMedia({ eligible: folder, history: [], count: 1 });
  assert.deepEqual(ids(facebook), ["i1"]);
  assert.deepEqual(ids(instagram), ["v1"]);
});

test("published and already-scheduled items are not picked again", () => {
  const result = selectNextMedia({
    eligible: folder,
    history: [
      { content_id: "v1", status: "published", rotation_number: 1 },
      { content_id: "i1", status: "scheduled", rotation_number: 1 },
    ],
    count: 3,
  });
  assert.deepEqual(ids(result), ["v2"]);
  assert.equal(result.exhausted, true);
});

test("stops when the folder runs out instead of starting over", () => {
  const result = selectNextMedia({
    eligible: folder,
    history: folder.map((item) => ({ content_id: item.id, status: "published", rotation_number: 1 })),
    count: 2,
  });
  assert.deepEqual(ids(result), []);
  assert.equal(result.rotation, 1);
  assert.equal(result.empty, true);
});

test("new media added to a used-up folder is picked up", () => {
  const result = selectNextMedia({
    eligible: [...folder, { id: "v3", media_type: "video" }],
    history: folder.map((item) => ({ content_id: item.id, status: "published", rotation_number: 1 })),
    count: 2,
  });
  assert.deepEqual(ids(result), ["v3"]);
});

test("a failed item is retried, but skipped after three failed attempts", () => {
  const retry = selectNextMedia({ eligible: folder, history: [{ content_id: "v1", status: "failed", rotation_number: 1, attempts: 2 }], count: 1 });
  const skip = selectNextMedia({ eligible: folder, history: [{ content_id: "v1", status: "failed", rotation_number: 1, attempts: 3 }], count: 1 });
  assert.deepEqual(ids(retry), ["v1"]);
  assert.deepEqual(ids(skip), ["i1"]);
});

test("cancelled (missed) items go back into the queue", () => {
  const result = selectNextMedia({ eligible: folder, history: [{ content_id: "v1", status: "cancelled", rotation_number: 1 }], count: 1 });
  assert.deepEqual(ids(result), ["v1"]);
});

test("items awaiting manual review are not reposted", () => {
  const result = selectNextMedia({ eligible: folder, history: [{ content_id: "v1", status: "uncertain", rotation_number: 1 }], count: 1 });
  assert.deepEqual(ids(result), ["i1"]);
});

test("an account already on a second rotation finishes it, then stops", () => {
  const result = selectNextMedia({
    eligible: folder,
    history: [
      ...folder.map((item) => ({ content_id: item.id, status: "published", rotation_number: 1 })),
      { content_id: "v1", status: "published", rotation_number: 2 },
    ],
    count: 5,
  });
  assert.equal(result.rotation, 2);
  assert.deepEqual(ids(result), ["i1", "v2"]);
  assert.equal(result.exhausted, true);
});
