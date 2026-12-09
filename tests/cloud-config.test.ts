import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import test from "node:test";
import { createCloudConfigStore, type SecureStorageLike } from "../server/cloud-config";
import { defaultCloudEndpoint, legacyCloudEndpoint } from "../shared/ipc";
import { createTemporaryDirectory } from "./temporary-directory";

const token = "cloud-config-token-0123456789abcdef0123456789";

function fakeSafeStorage(available = true): SecureStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`enc:${value}`, "utf8"),
    decryptString: (value) => {
      const text = value.toString("utf8");
      if (!text.startsWith("enc:")) throw new Error("decrypt failed");
      return text.slice(4);
    },
  };
}

test("云端配置加密保存并在读取时还原", async () => {
  const root = await createTemporaryDirectory("dayflow-cloud-config-");
  const store = createCloudConfigStore({ userDataRoot: root, safeStorage: fakeSafeStorage() });
  await store.write({ endpoint: "https://data.example.com/dayflow-api/", token });
  const raw = await readFile(store.filename, "utf8");
  assert.equal(raw.includes(token), false);
  assert.equal(raw.includes("https://data.example.com/dayflow-api"), true);
  const loaded = await store.read();
  assert.deepEqual(loaded, { configured: true, endpoint: "https://data.example.com/dayflow-api", token });
  await store.clear();
  assert.deepEqual(await store.read(), { configured: false });
});

test("旧的 8443 地址会自动迁移到 443", async () => {
  const root = await createTemporaryDirectory("dayflow-cloud-config-");
  const store = createCloudConfigStore({ userDataRoot: root, safeStorage: fakeSafeStorage() });
  await store.write({ endpoint: legacyCloudEndpoint, token });
  const loaded = await store.read();
  assert.equal(loaded.configured, true);
  assert.equal(loaded.endpoint, defaultCloudEndpoint);
  assert.equal(loaded.token, token);
});

test("非法地址和不可用加密会拒绝保存", async () => {
  const root = await createTemporaryDirectory("dayflow-cloud-config-");
  const store = createCloudConfigStore({ userDataRoot: root, safeStorage: fakeSafeStorage() });
  await assert.rejects(() => store.write({ endpoint: "http://example.com", token }), /HTTPS/);
  const unavailable = createCloudConfigStore({ userDataRoot: root, safeStorage: fakeSafeStorage(false) });
  await assert.rejects(() => unavailable.write({ endpoint: "https://data.example.com", token }), /凭据加密/);
});

test("令牌解密失败时返回未配置并保留文件", async () => {
  const root = await createTemporaryDirectory("dayflow-cloud-config-");
  const store = createCloudConfigStore({ userDataRoot: root, safeStorage: fakeSafeStorage() });
  await store.write({ endpoint: "https://data.example.com", token });
  await writeFile(store.filename, JSON.stringify({
    version: 1,
    endpoint: "https://data.example.com",
    token: { scheme: "safeStorage-v1", data: Buffer.from("plain-text", "utf8").toString("base64") },
  }), "utf8");
  const loaded = await store.read();
  assert.equal(loaded.configured, false);
  assert.match(loaded.error || "", /解密/);
  const raw = await readFile(store.filename, "utf8");
  assert.equal(raw.includes("plain-text"), false);
});
