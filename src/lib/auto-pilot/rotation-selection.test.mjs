import test from "node:test";
import assert from "node:assert/strict";
import { selectRotationMedia } from "./rotation-selection.mjs";

const videos = [{ id: "v1", media_type: "video" }, { id: "v2", media_type: "video" }];
const images = [{ id: "i1", media_type: "image" }];

test("same original media remains independently selectable for each account", () => {
  const fb = selectRotationMedia({ eligible: [...videos, ...images], history: [], remainingVideos: 1, remainingImages: 1 });
  const ig = selectRotationMedia({ eligible: [...videos, ...images], history: [], remainingVideos: 1, remainingImages: 1 });
  assert.deepEqual(fb.selected.map(x => x.id), ["v1", "i1"]);
  assert.deepEqual(ig.selected.map(x => x.id), ["v1", "i1"]);
});

test("published content is not repeated in the same account rotation", () => {
  const result = selectRotationMedia({
    eligible: [...videos, ...images],
    history: [{ content_id: "v1", status: "published", rotation_number: 1 }],
    remainingVideos: 2, remainingImages: 1,
  });
  assert.deepEqual(result.selected.map(x => x.id), ["v2", "i1"]);
});

test("failed content remains eligible for retry", () => {
  const result = selectRotationMedia({
    eligible: videos,
    history: [{ content_id: "v1", status: "failed", rotation_number: 1 }],
    remainingVideos: 1, remainingImages: 0,
  });
  assert.deepEqual(result.selected.map(x => x.id), ["v1"]);
});

test("new rotation begins only after every eligible item succeeded", () => {
  const result = selectRotationMedia({
    eligible: videos,
    history: [
      { content_id: "v1", status: "published", rotation_number: 1 },
      { content_id: "v2", status: "published", rotation_number: 1 },
    ],
    remainingVideos: 1, remainingImages: 0,
  });
  assert.equal(result.rotation, 2);
  assert.deepEqual(result.selected.map(x => x.id), ["v1"]);
});

test("reserved items are not selected twice in the same rotation", () => {
  const result = selectRotationMedia({
    eligible: videos,
    history: [{ content_id: "v1", status: "scheduled", rotation_number: 1 }],
    remainingVideos: 2, remainingImages: 0,
  });
  assert.deepEqual(result.selected.map(x => x.id), ["v2"]);
});

test("video-only quota never selects images", () => {
  const result = selectRotationMedia({
    eligible: [...videos, ...images], history: [], remainingVideos: 2, remainingImages: 0,
  });
  assert.deepEqual(result.selected.map(x => x.media_type), ["video", "video"]);
});
