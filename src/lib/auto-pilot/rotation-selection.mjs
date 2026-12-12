export function selectRotationMedia({ eligible, history, remainingVideos, remainingImages }) {
  const latestRotation = Math.max(1, ...history.map((row) => row.rotation_number));
  const currentRows = history.filter((row) => row.rotation_number === latestRotation);
  const successfulIds = new Set(currentRows.filter((row) => row.status === "published").map((row) => row.content_id));
  const reservedIds = new Set(currentRows.filter((row) =>
    ["scheduled", "processing", "uncertain"].includes(row.status),
  ).map((row) => row.content_id));

  let rotation = latestRotation;
  let available = eligible.filter((item) => !successfulIds.has(item.id) && !reservedIds.has(item.id));
  if (!available.length && eligible.length > 0 && eligible.every((item) => successfulIds.has(item.id))) {
    rotation = latestRotation + 1;
    available = eligible;
  }

  const selected = [];
  let videos = 0;
  let images = 0;
  for (const item of available) {
    if (item.media_type === "video" && videos < remainingVideos) { selected.push(item); videos++; }
    if (item.media_type === "image" && images < remainingImages) { selected.push(item); images++; }
    if (videos >= remainingVideos && images >= remainingImages) break;
  }
  return { rotation, selected };
}
