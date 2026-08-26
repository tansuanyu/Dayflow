import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import test from "node:test";

test("照片地图使用本地 MapLibre/PMTiles 底图并提供时间轨迹播放", async () => {
  const [page, map, worker, main, builder] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/photo-map.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/maplibre-worker-url.ts", import.meta.url), "utf8"),
    readFile(new URL("../desktop/main.cjs", import.meta.url), "utf8"),
    readFile(new URL("../electron-builder.yml", import.meta.url), "utf8"),
  ]);

  assert.match(page, /import \{ PhotoMap \} from "\.\/photo-map"/);
  assert.doesNotMatch(page, /等距圆柱投影/);
  assert.match(map, /pmtiles:\/\/dayflow-map:\/\/basemap\/east-asia\.pmtiles/);
  assert.match(map, /new maplibre\.Map/);
  assert.match(map, /setWorkerUrl\(worker\.default\)/);
  assert.match(worker, /maplibre-gl-worker\.mjs\?worker&url/);
  assert.match(map, /播放轨迹/);
  assert.match(map, /requestAnimationFrame/);
  assert.match(main, /protocol\.handle\("dayflow-map"/);
  assert.match(builder, /from: resources\/map[\s\S]*to: map/);
  assert.ok((await stat(new URL("../resources/map/basemap/east-asia.pmtiles", import.meta.url))).size > 90_000_000);
});
