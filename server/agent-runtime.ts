import path from "node:path";
import { asRuntimeDataStore, isCloudConfigured, openDesktopDataStore, resolveDesktopControlPaths } from "./desktop-control";
import { openRuntimeDataStore, type RuntimeDataStoreHandle } from "./runtime-store";
import { ValidationError } from "./store";

export type OpenAgentRuntimeOptions = {
  dataDir?: string;
  environment?: Record<string, string | undefined>;
  watchFiles?: boolean;
};

/**
 * Prefers the running desktop app (its control pipe follows the cloud/local mode),
 * and only falls back to the local store when cloud is not configured.
 */
export async function openAgentRuntime(options: OpenAgentRuntimeOptions = {}): Promise<RuntimeDataStoreHandle> {
  const environment = options.environment ?? process.env;
  const allowLocalFallback = environment.DAYFLOW_AGENT_ALLOW_LOCAL_FALLBACK === "1";
  const explicitDataDir = options.dataDir
    ?? environment.DAYFLOW_DATA_DIR
    ?? environment.DAYFLOW_DATABASE_PATH
    ?? environment.DAYFLOW_STORAGE;
  if (environment.DAYFLOW_AGENT_TARGET !== "local" && !explicitDataDir) {
    const paths = resolveDesktopControlPaths(environment);
    if (paths) {
      const store = await openDesktopDataStore(paths);
      if (store) {
        const status = store.getStatus();
        if (status.configured && status.mode !== "remote" && !allowLocalFallback) {
          throw new ValidationError("云端已配置，但桌面端当前未连接云端。请先在 Dayflow 中恢复云端连接，或设置 DAYFLOW_AGENT_ALLOW_LOCAL_FALLBACK=1 使用本地数据。");
        }
        return {
          dataDir: path.join(paths.userDataRoot, "data"),
          runtime: {
            format: 1,
            backend: "desktop",
            engine: status.mode === "remote" ? "cloud" : "local",
            databaseFile: null,
            source: "desktop",
            databasePath: null,
          },
          store: asRuntimeDataStore(store),
        };
      }
      if (!allowLocalFallback && await isCloudConfigured(paths.userDataRoot)) {
        throw new ValidationError("云端已配置，但 Dayflow 桌面端没有运行。请先启动桌面端，让 Agent 通过它读写云端数据。");
      }
    }
  }
  return openRuntimeDataStore(options);
}
