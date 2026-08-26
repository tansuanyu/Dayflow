import type { Photo } from "./model";

export const PHOTO_TRACK_GAP_MS = 36 * 60 * 60 * 1000;

export type LocatedPhoto = Photo & { latitude: number; longitude: number };

export function isLocatedPhoto(photo: Photo): photo is LocatedPhoto {
  return photo.latitude !== null && photo.longitude !== null;
}

export function chronologicalLocatedPhotos(photos: Photo[]): LocatedPhoto[] {
  return photos
    .filter(isLocatedPhoto)
    .filter((photo) => photo.capturedAt !== null)
    .sort((left, right) => {
      const timestamp = new Date(left.capturedAt!).getTime() - new Date(right.capturedAt!).getTime();
      return timestamp || left.id.localeCompare(right.id);
    });
}

export function photoTrackSegments(photos: Photo[], gapMs = PHOTO_TRACK_GAP_MS): LocatedPhoto[][] {
  const ordered = chronologicalLocatedPhotos(photos);
  const segments: LocatedPhoto[][] = [];
  for (const photo of ordered) {
    const current = segments.at(-1);
    const previous = current?.at(-1);
    if (!current || !previous || new Date(photo.capturedAt!).getTime() - new Date(previous.capturedAt!).getTime() > gapMs) {
      segments.push([photo]);
    } else {
      current.push(photo);
    }
  }
  return segments;
}

export function interpolatePhotoCoordinate(from: LocatedPhoto, to: LocatedPhoto, progress: number): [number, number] {
  const amount = Math.max(0, Math.min(1, progress));
  return [
    from.longitude + (to.longitude - from.longitude) * amount,
    from.latitude + (to.latitude - from.latitude) * amount,
  ];
}
