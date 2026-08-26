import type { Photo } from "./model";

const photoNameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export function comparePhotosByCapturedAt(left: Photo, right: Photo): number {
  if (left.capturedAt && right.capturedAt) {
    const timeDifference = new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime();
    if (timeDifference) return timeDifference;
  } else if (left.capturedAt) {
    return -1;
  } else if (right.capturedAt) {
    return 1;
  }

  return photoNameCollator.compare(left.name, right.name) || left.id.localeCompare(right.id);
}

export function photosByCapturedAt(photos: Photo[]): Photo[] {
  return [...photos].sort(comparePhotosByCapturedAt);
}
