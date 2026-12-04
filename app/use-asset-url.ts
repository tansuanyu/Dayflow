"use client";

import { useEffect, useState } from "react";

const transparentPixel = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";
const thumbnailPreviews = new Set(["1", "grid-v2", "crop-v1", "crop-v2", "crop-v3", "crop-v4"]);
const cache = new Map<string, Promise<string>>();
const maximumCachedAssets = 200;

type AssetReference = { kind: string; filename: string; thumbnail: boolean };

function parseAssetUrl(url: string): AssetReference | null {
  if (!url.startsWith("dayflow-asset://")) return null;
  try {
    const parsed = new URL(url);
    const filename = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
    if (!parsed.hostname || !filename) return null;
    return {
      kind: parsed.hostname,
      filename,
      thumbnail: thumbnailPreviews.has(parsed.searchParams.get("preview") || "") || parsed.searchParams.get("thumbnail") === "1",
    };
  } catch {
    return null;
  }
}

function loadAsset(url: string, reference: AssetReference): Promise<string> {
  const loader = window.__dayflowMediaUrl;
  if (!loader) return Promise.resolve(url);
  const pending = loader(reference.kind, reference.filename, reference.thumbnail);
  cache.set(url, pending);
  if (cache.size > maximumCachedAssets) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  return pending;
}

export function useAssetUrl(url: string | null | undefined): string {
  const mobile = typeof window !== "undefined" && Boolean(window.__DAYFLOW_MOBILE__);
  const [loaded, setLoaded] = useState<{ url: string; value: string } | null>(null);

  useEffect(() => {
    if (!mobile || !url) return;
    const reference = parseAssetUrl(url);
    if (!reference) return;
    let active = true;
    const pending = cache.get(url) ?? loadAsset(url, reference);
    void pending
      .then((value) => {
        if (active) setLoaded({ url, value });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [mobile, url]);

  if (!mobile) return url ?? "";
  if (!url) return transparentPixel;
  if (!parseAssetUrl(url)) return url;
  return loaded?.url === url ? loaded.value : transparentPixel;
}
