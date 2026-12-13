export type RotationMedia = { id: string; media_type: "image" | "video" };
export type RotationDelivery = { content_id: string; status: string; rotation_number: number; attempts?: number };
export const MAX_FAILED_ATTEMPTS: number;
export function selectNextMedia<T extends RotationMedia>(args: {
  eligible: T[];
  history: RotationDelivery[];
  count: number;
  maxFailedAttempts?: number;
}): { rotation: number; selected: T[]; exhausted: boolean; empty: boolean };
