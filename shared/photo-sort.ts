import type { Photo } from "./model";

const photoNameCollator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

export type PhotoSortDirection = "asc" | "desc";

export function comparePhotosByCapturedAt(left: Photo, right: Photo, direction: PhotoSortDirection = "asc"): number {
  if (left.capturedAt && right.capturedAt) {
    const timeDifference = new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime();
    if (timeDifference) return direction === "asc" ? timeDifference : -timeDifference;
  } else if (left.capturedAt) {
    return -1;
  } else if (right.capturedAt) {
    return 1;
  }

  return photoNameCollator.compare(left.name, right.name) || left.id.localeCompare(right.id);
}

export function photosByCapturedAt(photos: Photo[], direction: PhotoSortDirection = "asc"): Photo[] {
  return [...photos].sort((left, right) => comparePhotosByCapturedAt(left, right, direction));
}
