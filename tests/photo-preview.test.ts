import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("照片库与成就选图器共享版本化预览和窗口化网格", async () => {
  const [page, main] = await Promise.all([
    readFile(new URL("../app/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../desktop/main.cjs", import.meta.url), "utf8"),
  ]);
  assert.match(page, /\?preview=grid-v2/);
  assert.match(page, /\?preview=crop-v4/);
  assert.match(main, /"crop-v4", "grid-v2"/);
  assert.match(page, /<WindowedGrid[\s\S]*className="photo-grid"/);
  assert.match(page, /getScrollElement:\s*\(\) => containerRef\.current\?\.closest<HTMLElement>\("\.main"\)/);
  assert.doesNotMatch(page, /useWindowVirtualizer/);
  assert.match(page, /<ScrollableWindowedGrid[\s\S]*className="achievement-photo-picker-grid"/);
  assert.doesNotMatch(page, /visible\.slice\(0, 300\)/);
});
