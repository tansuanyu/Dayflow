import { access } from "node:fs/promises";
import { createSqliteStore, type SqliteDataStore } from "./database/store";
import { resolveRuntimeStorage, type ResolvedRuntimeStorage } from "./runtime-storage";
import { createStore, resolveDefaultDataDir, ValidationError, type DataStore } from "./store";

export type RuntimeDataStore = DataStore | SqliteDataStore;

export type AgentRuntimeInfo =
  | ResolvedRuntimeStorage
  | {
      format: 1;
      backend: "desktop";
      engine: "local" | "cloud";
      databaseFile: null;
      source: "desktop";
      databasePath: null;
    };

export type RuntimeDataStoreHandle = {
  dataDir: string;
  runtime: AgentRuntimeInfo;
  store: RuntimeDataStore;
};

export async function openRuntimeDataStore(options: {
  dataDir?: string;
  environment?: Record<string, string | undefined>;
  watchFiles?: boolean;
} = {}): Promise<RuntimeDataStoreHandle> {
  const dataDir = options.dataDir ?? resolveDefaultDataDir();
  const runtime = await resolveRuntimeStorage({ dataDir, environment: options.environment });
  if (runtime.engine === "yaml") {
    return {
      dataDir,
      runtime,
      store: await createStore({ dataDir, watchFiles: options.watchFiles ?? false }),
    };
  }
  try {
    await access(runtime.databasePath);
  } catch {
    throw new ValidationError("SQLite 数据库尚未初始化，请先通过桌面端完成安全迁移");
  }
  return {
    dataDir,
    runtime,
    store: await createSqliteStore({ databasePath: runtime.databasePath }),
  };
}
