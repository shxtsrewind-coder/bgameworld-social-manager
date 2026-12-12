export type RotationMedia = { id: string; media_type: "image" | "video" };
export type RotationDelivery = { content_id: string; status: string; rotation_number: number };
export function selectRotationMedia(args: {
  eligible: RotationMedia[];
  history: RotationDelivery[];
  remainingVideos: number;
  remainingImages: number;
}): { rotation: number; selected: RotationMedia[] };
