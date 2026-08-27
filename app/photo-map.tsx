"use client";
/* eslint-disable @next/next/no-img-element -- local Electron protocol images are already generated previews */

import { layers, namedFlavor } from "@protomaps/basemaps";
import type { Feature, FeatureCollection, LineString, Point } from "geojson";
import type { GeoJSONSource, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Photo } from "@/shared/model";
import { interpolatePhotoCoordinate, isLocatedPhoto, photoTrackSegments, type LocatedPhoto } from "@/shared/photo-map";

const BASEMAP_SOURCE = "dayflow-basemap";
const PHOTO_SOURCE = "dayflow-photo-points";
const ROUTE_SOURCE = "dayflow-photo-route";
const PROGRESS_SOURCE = "dayflow-photo-progress";
const HEAD_SOURCE = "dayflow-photo-head";
const EMPTY_LINES: FeatureCollection<LineString> = { type: "FeatureCollection", features: [] };
const EMPTY_POINTS: FeatureCollection<Point> = { type: "FeatureCollection", features: [] };

let mapRuntimePromise: Promise<typeof import("maplibre-gl")> | null = null;
let pmtilesProtocol: import("pmtiles").Protocol | null = null;

function loadMapRuntime() {
  if (!mapRuntimePromise) {
    mapRuntimePromise = Promise.all([import("maplibre-gl"), import("pmtiles"), import("./maplibre-worker-url")]).then(([maplibre, pmtiles, worker]) => {
      maplibre.setWorkerUrl(worker.default);
      pmtilesProtocol = new pmtiles.Protocol();
      maplibre.addProtocol("pmtiles", pmtilesProtocol.tile);
      return maplibre;
    });
  }
  return mapRuntimePromise;
}

function offlineMapStyle(): StyleSpecification {
  return {
    version: 8,
    glyphs: "dayflow-map://fonts/{fontstack}/{range}.pbf",
    sprite: "dayflow-map://sprites/v4/light",
    sources: {
      [BASEMAP_SOURCE]: {
        type: "vector",
        url: "pmtiles://dayflow-map://basemap/east-asia.pmtiles",
        attribution: "© OpenStreetMap contributors · Protomaps",
      },
    },
    layers: layers(BASEMAP_SOURCE, namedFlavor("light"), { lang: "zh" }) as StyleSpecification["layers"],
  };
}

function pointFeatures(photos: LocatedPhoto[]): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: photos.map((photo) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [photo.longitude, photo.latitude] },
      properties: {
        photoId: photo.id,
        name: photo.name,
        location: photo.location,
        capturedAt: photo.capturedAt || "",
      },
    })),
  };
}

function routeFeatures(segments: LocatedPhoto[][]): FeatureCollection<LineString> {
  return {
    type: "FeatureCollection",
    features: segments
      .filter((segment) => segment.length > 1)
      .map((segment, index) => ({
        type: "Feature",
        id: index,
        properties: {},
        geometry: { type: "LineString", coordinates: segment.map((photo) => [photo.longitude, photo.latitude]) },
      })),
  };
}

function progressFeatures(segments: LocatedPhoto[][], activeIndex: number, interpolated?: [number, number]): FeatureCollection<LineString> {
  let remaining = Math.max(0, activeIndex + 1);
  const features: Feature<LineString>[] = [];
  for (let segmentIndex = 0; segmentIndex < segments.length && remaining > 0; segmentIndex += 1) {
    const segment = segments[segmentIndex];
    const count = Math.min(segment.length, remaining);
    const coordinates = segment.slice(0, count).map((photo) => [photo.longitude, photo.latitude]);
    remaining -= count;
    if (remaining === 0 && interpolated) coordinates.push(interpolated);
    if (coordinates.length > 1) {
      features.push({ type: "Feature", id: segmentIndex, properties: {}, geometry: { type: "LineString", coordinates } });
    }
  }
  return { type: "FeatureCollection", features };
}

function headFeature(photo?: LocatedPhoto, coordinate?: [number, number]): FeatureCollection<Point> {
  if (!photo) return EMPTY_POINTS;
  return {
    type: "FeatureCollection",
    features: [{
      type: "Feature",
      properties: { photoId: photo.id },
      geometry: { type: "Point", coordinates: coordinate || [photo.longitude, photo.latitude] },
    }],
  };
}

function setSourceData(map: MapLibreMap, id: string, data: FeatureCollection) {
  (map.getSource(id) as GeoJSONSource | undefined)?.setData(data);
}

function fitLocatedPhotos(map: MapLibreMap, photos: LocatedPhoto[]) {
  if (!photos.length) return;
  if (photos.length === 1) {
    map.easeTo({ center: [photos[0].longitude, photos[0].latitude], zoom: 9, duration: 500 });
    return;
  }
  const west = Math.min(...photos.map((photo) => photo.longitude));
  const east = Math.max(...photos.map((photo) => photo.longitude));
  const south = Math.min(...photos.map((photo) => photo.latitude));
  const north = Math.max(...photos.map((photo) => photo.latitude));
  map.fitBounds([[west, south], [east, north]], { padding: 58, maxZoom: 9, duration: 650 });
}

function addPhotoLayers(map: MapLibreMap, located: LocatedPhoto[], segments: LocatedPhoto[][]) {
  map.addSource(ROUTE_SOURCE, { type: "geojson", data: routeFeatures(segments) });
  map.addLayer({
    id: ROUTE_SOURCE,
    type: "line",
    source: ROUTE_SOURCE,
    paint: { "line-color": "#9e7b2b", "line-width": 3, "line-opacity": 0.3, "line-dasharray": [1.5, 1.5] },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  map.addSource(PROGRESS_SOURCE, { type: "geojson", data: EMPTY_LINES });
  map.addLayer({
    id: PROGRESS_SOURCE,
    type: "line",
    source: PROGRESS_SOURCE,
    paint: { "line-color": "#c69118", "line-width": 5, "line-opacity": 0.92 },
    layout: { "line-cap": "round", "line-join": "round" },
  });
  map.addSource(PHOTO_SOURCE, { type: "geojson", data: pointFeatures(located) });
  map.addLayer({
    id: PHOTO_SOURCE,
    type: "circle",
    source: PHOTO_SOURCE,
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 4, 9, 7],
      "circle-color": "#167d72",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 2,
      "circle-opacity": 0.9,
    },
  });
  map.addSource(HEAD_SOURCE, { type: "geojson", data: EMPTY_POINTS });
  map.addLayer({
    id: HEAD_SOURCE,
    type: "circle",
    source: HEAD_SOURCE,
    paint: {
      "circle-radius": 9,
      "circle-color": "#d6a524",
      "circle-stroke-color": "#ffffff",
      "circle-stroke-width": 4,
      "circle-opacity": 1,
    },
  });
}

function photoTimeLabel(value: string | null) {
  if (!value) return "时间未记录";
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Shanghai" }).format(new Date(value));
}

export function PhotoMap({ photos, onOpen }: { photos: Photo[]; onOpen: (photo: Photo) => void }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const loadedRef = useRef(false);
  const located = useMemo(() => photos.filter(isLocatedPhoto), [photos]);
  const segments = useMemo(() => photoTrackSegments(photos), [photos]);
  const track = useMemo(() => segments.flatMap((segment, segmentIndex) => segment.map((photo) => ({ photo, segmentIndex }))), [segments]);
  const locatedRef = useRef(located);
  const segmentsRef = useRef(segments);
  const photosByIdRef = useRef(new Map(photos.map((photo) => [photo.id, photo])));
  const onOpenRef = useRef(onOpen);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);

  useEffect(() => {
    locatedRef.current = located;
    segmentsRef.current = segments;
    photosByIdRef.current = new Map(photos.map((photo) => [photo.id, photo]));
    onOpenRef.current = onOpen;
  }, [located, onOpen, photos, segments]);

  useEffect(() => {
    if (!containerRef.current || !locatedRef.current.length) {
      setStatus("ready");
      return;
    }
    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let loadTimer = 0;
    void loadMapRuntime().then((maplibre) => {
      if (disposed || !containerRef.current) return;
      const map = new maplibre.Map({
        container: containerRef.current,
        style: offlineMapStyle(),
        center: [115, 35],
        zoom: 3.5,
        minZoom: 2.5,
        maxZoom: 14,
        maxBounds: [[94, 19], [136, 51]],
        localIdeographFontFamily: '"Microsoft YaHei", "PingFang SC", sans-serif',
        attributionControl: false,
        locale: {
          "NavigationControl.ZoomIn": "放大",
          "NavigationControl.ZoomOut": "缩小",
          "NavigationControl.ResetBearing": "重置方向",
        },
      });
      mapRef.current = map;
      map.addControl(new maplibre.NavigationControl({ showCompass: false }), "top-right");
      map.addControl(new maplibre.AttributionControl({ compact: true, customAttribution: "© OpenStreetMap contributors · Protomaps" }), "bottom-right");
      let initialMapError = "";
      map.on("error", (event) => { initialMapError ||= event.error?.message || ""; });
      loadTimer = window.setTimeout(() => {
        if (disposed || loadedRef.current) return;
        setError(initialMapError || "本地底图加载超时，请重新进入图片地图。若问题持续，请确认地图资源完整。");
        setStatus("error");
      }, 20_000);
      map.once("load", () => {
        if (disposed) return;
        window.clearTimeout(loadTimer);
        addPhotoLayers(map, locatedRef.current, segmentsRef.current);
        loadedRef.current = true;
        setSourceData(map, PROGRESS_SOURCE, progressFeatures(segmentsRef.current, 0));
        setSourceData(map, HEAD_SOURCE, headFeature(segmentsRef.current[0]?.[0]));
        fitLocatedPhotos(map, locatedRef.current);
        setStatus("ready");
      });
      map.on("click", PHOTO_SOURCE, (event) => {
        const id = event.features?.[0]?.properties?.photoId;
        const photo = typeof id === "string" ? photosByIdRef.current.get(id) : undefined;
        if (photo) onOpenRef.current(photo);
      });
      map.on("mouseenter", PHOTO_SOURCE, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", PHOTO_SOURCE, () => { map.getCanvas().style.cursor = ""; });
      resizeObserver = new ResizeObserver(() => map.resize());
      resizeObserver.observe(containerRef.current);
    }).catch((cause) => {
      if (disposed) return;
      setError(cause instanceof Error ? cause.message : "离线地图初始化失败");
      setStatus("error");
    });
    return () => {
      disposed = true;
      if (loadTimer) window.clearTimeout(loadTimer);
      resizeObserver?.disconnect();
      loadedRef.current = false;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !loadedRef.current) return;
    setSourceData(map, PHOTO_SOURCE, pointFeatures(located));
    setSourceData(map, ROUTE_SOURCE, routeFeatures(segments));
  }, [located, segments]);

  const trackKey = track.map((entry) => entry.photo.id).join("\u0000");
  useEffect(() => {
    const resetTimer = window.setTimeout(() => {
      setPlaying(false);
      setActiveIndex(0);
    }, 0);
    const map = mapRef.current;
    if (map && loadedRef.current) {
      setSourceData(map, PROGRESS_SOURCE, progressFeatures(segments, 0));
      setSourceData(map, HEAD_SOURCE, headFeature(track[0]?.photo));
    }
    return () => window.clearTimeout(resetTimer);
  }, [trackKey, segments, track]);

  useEffect(() => {
    if (!playing) return;
    const map = mapRef.current;
    const current = track[activeIndex];
    const next = track[activeIndex + 1];
    if (!map || !loadedRef.current || !current || !next) {
      setPlaying(false);
      return;
    }
    let animationFrame = 0;
    let timer = 0;
    if (current.segmentIndex !== next.segmentIndex) {
      map.easeTo({ center: [next.photo.longitude, next.photo.latitude], duration: 450 / speed, zoom: Math.max(map.getZoom(), 6) });
      timer = window.setTimeout(() => {
        setSourceData(map, PROGRESS_SOURCE, progressFeatures(segments, activeIndex + 1));
        setSourceData(map, HEAD_SOURCE, headFeature(next.photo));
        setActiveIndex(activeIndex + 1);
      }, 520 / speed);
    } else {
      const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      const duration = reduceMotion ? 30 : 1100 / speed;
      const startedAt = performance.now();
      map.easeTo({ center: [next.photo.longitude, next.photo.latitude], duration, zoom: Math.max(map.getZoom(), 6), essential: false });
      const frame = (now: number) => {
        const progress = Math.min(1, (now - startedAt) / duration);
        const coordinate = interpolatePhotoCoordinate(current.photo, next.photo, progress);
        setSourceData(map, PROGRESS_SOURCE, progressFeatures(segments, activeIndex, coordinate));
        setSourceData(map, HEAD_SOURCE, headFeature(current.photo, coordinate));
        if (progress < 1) animationFrame = requestAnimationFrame(frame);
        else {
          setSourceData(map, PROGRESS_SOURCE, progressFeatures(segments, activeIndex + 1));
          setSourceData(map, HEAD_SOURCE, headFeature(next.photo));
          setActiveIndex(activeIndex + 1);
        }
      };
      animationFrame = requestAnimationFrame(frame);
    }
    return () => {
      if (animationFrame) cancelAnimationFrame(animationFrame);
      if (timer) window.clearTimeout(timer);
    };
  }, [activeIndex, playing, segments, speed, track]);

  const activePhoto = track[activeIndex]?.photo;
  const showTrackPosition = (index: number) => {
    const nextIndex = Math.max(0, Math.min(track.length - 1, index));
    const photo = track[nextIndex]?.photo;
    setPlaying(false);
    setActiveIndex(nextIndex);
    const map = mapRef.current;
    if (!map || !loadedRef.current || !photo) return;
    setSourceData(map, PROGRESS_SOURCE, progressFeatures(segments, nextIndex));
    setSourceData(map, HEAD_SOURCE, headFeature(photo));
    map.easeTo({ center: [photo.longitude, photo.latitude], zoom: Math.max(map.getZoom(), 7), duration: 450 });
  };

  if (!located.length) {
    return (
      <section className="panel photo-map-panel photo-map-empty">
        <span>⌖</span>
        <h3>还没有可定位的图片</h3>
        <p>图片包含 GPS 经纬度后，会在这里显示真实离线地图和拍摄轨迹。</p>
      </section>
    );
  }

  return (
    <section className="panel photo-map-panel">
      <div className="photo-map-copy">
        <div>
          <p className="eyebrow">OFFLINE MAP · EAST ASIA</p>
          <h3>真实离线地图</h3>
          <p>{located.length} 张有 GPS 坐标；{track.length} 张可按拍摄时间播放。</p>
        </div>
        <div className="photo-map-badges">
          <span>本地 PMTiles</span>
          <span>缩放 0–9</span>
        </div>
      </div>
      <div className="photo-map-stage">
        <div ref={containerRef} className="photo-map-canvas" aria-label="照片拍摄位置真实离线地图" />
        {status === "loading" && <div className="photo-map-loading"><i />正在加载本地地图…</div>}
        {status === "error" && <div className="photo-map-error"><strong>地图加载失败</strong><span>{error || "请确认离线地图资源完整。"}</span></div>}
        <div className="photo-map-legend"><i /><span>照片位置</span><b /><span>拍摄轨迹</span></div>
        {activePhoto && (
          <button className="photo-map-active" type="button" onClick={() => onOpen(activePhoto)}>
            <img src={`dayflow-asset://photo/${encodeURIComponent(activePhoto.assetPath.split("/").at(-1) || "")}?preview=grid-v2`} alt="" />
            <span><strong>{activePhoto.name}</strong><small>{photoTimeLabel(activePhoto.capturedAt)}{activePhoto.location ? ` · ${activePhoto.location}` : ""}</small></span>
          </button>
        )}
      </div>
      <div className="photo-map-controls">
        <div>
          <button className="secondary" type="button" onClick={() => mapRef.current && fitLocatedPhotos(mapRef.current, located)}>适应全部</button>
          <button className="primary" type="button" disabled={track.length < 2 || status !== "ready"} onClick={() => {
            if (playing) setPlaying(false);
            else {
              if (activeIndex >= track.length - 1) showTrackPosition(0);
              setPlaying(true);
            }
          }}>{playing ? "暂停轨迹" : activeIndex >= track.length - 1 ? "重新播放" : "播放轨迹"}</button>
        </div>
        <input aria-label="轨迹播放位置" type="range" min={0} max={Math.max(0, track.length - 1)} value={Math.min(activeIndex, Math.max(0, track.length - 1))} disabled={!track.length} onChange={(event) => showTrackPosition(Number(event.target.value))} />
        <label>速度<select value={speed} onChange={(event) => setSpeed(Number(event.target.value))}><option value={0.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option></select></label>
        <span>{track.length ? `${activeIndex + 1} / ${track.length}` : "无轨迹"}</span>
      </div>
      <p className="photo-map-note">轨迹按拍摄时间排序，间隔超过 36 小时会自动断开，避免把不同旅程错误连接。底图完全来自本地，不上传位置，也不会请求公共地图服务。</p>
    </section>
  );
}
