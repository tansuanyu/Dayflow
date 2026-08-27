import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PhotoBatchImportDialog } from "../app/page";
import type { PhotoImportJob } from "../shared/model";

const callbacks = {
  onClose: () => undefined,
  onStart: async () => undefined,
  onStatus: async () => true,
  onCancel: async () => true,
};

test("批量目录选择后显示应用内类别确认窗口", () => {
  const html = renderToStaticMarkup(createElement(PhotoBatchImportDialog, {
    directory: "C:\\Pictures\\旅行",
    categories: ["旅行", "生活"],
    defaultCategory: "旅行",
    waitingForJob: false,
    ...callbacks,
  }));

  assert.match(html, /批量导入图片/);
  assert.match(html, /C:\\Pictures\\旅行/);
  assert.match(html, /归档类别/);
  assert.match(html, /开始导入/);
});

test("批量导入窗口展示进度、分类统计和暂停操作", () => {
  const job: PhotoImportJob = {
    id: "photo_import_test",
    rootPath: "C:\\Pictures\\旅行",
    category: "旅行",
    status: "active",
    total: 10,
    imported: 4,
    skipped: 1,
    failed: 1,
    pending: 4,
    acknowledged: false,
    createdAt: "2026-08-25T00:00:00.000Z",
    updatedAt: "2026-08-25T00:01:00.000Z",
  };
  const html = renderToStaticMarkup(createElement(PhotoBatchImportDialog, {
    directory: job.rootPath,
    categories: [job.category],
    defaultCategory: job.category,
    job,
    waitingForJob: false,
    ...callbacks,
  }));

  assert.match(html, /正在导入图片/);
  assert.match(html, /已处理 6 \/ 10 张图片/);
  assert.match(html, /aria-valuenow="60"/);
  assert.match(html, /4<\/strong><span>已导入/);
  assert.match(html, /1<\/strong><span>重复跳过/);
  assert.match(html, /暂停导入/);
  assert.match(html, /取消导入/);
  assert.match(html, /后台运行/);
});
