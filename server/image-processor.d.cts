export declare const imageProcessor: {
  validate(content: Buffer): Promise<
    | {
        width: number;
        height: number;
        capturedAt?: string | null;
        latitude?: number | null;
        longitude?: number | null;
      }
    | void
  >;
  thumbnail(content: Buffer, kind: "icon" | "cover" | "photo-grid"): Promise<Buffer>;
};
