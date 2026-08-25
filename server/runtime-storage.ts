import { randomUUID } from "node:crypto";
import { access, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ValidationError } from "./store";

export const runtimeStorageConfigFilename = "storage.json";
export const defaultSqliteDatabaseFilename = "dayflow.sqlite3";

export type LocalStorageEngine = "yaml" | "sqlite";
export type RuntimeStorageSource = "default" | "marker" | "environment";

export type RuntimeStorageConfig = {
  format: 1;
  backend: "local";
  engine: LocalStorageEngine;
  databaseFile: string | null;
};

export type ResolvedRuntimeStorage = RuntimeStorageConfig & {
  source: RuntimeStorageSource;
  databasePath: string;
};

function defaultConfig(): RuntimeStorageConfig {
  return { format: 1, backend: "local", engine: "yaml", databaseFile: null };
}

function parseConfig(value: unknown): RuntimeStorageConfig {
  if (!value || typeof value !== "object") throw new ValidationError("运行时存储配置格式无效");
  const config = value as Partial<RuntimeStorageConfig>;
  if (config.format !== 1 || config.backend !== "local" || (config.engine !== "yaml" && config.engine !== "sqlite")) {
    throw new ValidationError("运行时存储配置版本或类型无效");
  }
  if (config.engine === "yaml") return defaultConfig();
  if (config.databaseFile !== defaultSqliteDatabaseFilename) throw new ValidationError("SQLite 数据库文件配置无效");
  return { format: 1, backend: "local", engine: "sqlite", databaseFile: defaultSqliteDatabaseFilename };
}

export async function readRuntimeStorageConfig(dataDir: string): Promise<RuntimeStorageConfig | null> {
  try {
    return parseConfig(JSON.parse(await readFile(path.join(dataDir, runtimeStorageConfigFilename), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if (error instanceof SyntaxError) throw new ValidationError("运行时存储配置不是有效 JSON");
    throw error;
  }
}

export async function resolveRuntimeStorage(options: {
  dataDir: string;
  environment?: Record<string, string | undefined>;
}): Promise<ResolvedRuntimeStorage> {
  const dataDir = path.resolve(options.dataDir);
  const environment = options.environment ?? process.env;
  const requestedEngine = environment.DAYFLOW_STORAGE;
  if (requestedEngine !== undefined && requestedEngine !== "yaml" && requestedEngine !== "sqlite") {
    throw new ValidationError("DAYFLOW_STORAGE 只能是 yaml 或 sqlite");
  }
  const explicitEngine: LocalStorageEngine | undefined = requestedEngine;
  const marker = await readRuntimeStorageConfig(dataDir);
  const config = explicitEngine
    ? { format: 1 as const, backend: "local" as const, engine: explicitEngine, databaseFile: explicitEngine === "sqlite" ? defaultSqliteDatabaseFilename : null }
    : marker ?? defaultConfig();
  const configuredDatabasePath = environment.DAYFLOW_DATABASE_PATH;
  const databasePath = config.engine === "sqlite" && configuredDatabasePath
    ? path.resolve(configuredDatabasePath)
    : path.join(dataDir, defaultSqliteDatabaseFilename);
  return {
    ...config,
    source: explicitEngine ? "environment" : marker ? "marker" : "default",
    databasePath,
  };
}

export async function activateSqliteRuntime(dataDir: string): Promise<RuntimeStorageConfig> {
  const resolvedDataDir = path.resolve(dataDir);
  await access(path.join(resolvedDataDir, defaultSqliteDatabaseFilename));
  const config: RuntimeStorageConfig = {
    format: 1,
    backend: "local",
    engine: "sqlite",
    databaseFile: defaultSqliteDatabaseFilename,
  };
  const target = path.join(resolvedDataDir, runtimeStorageConfigFilename);
  const temporary = path.join(resolvedDataDir, `.${runtimeStorageConfigFilename}.${process.pid}.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
    await rename(temporary, target);
    return config;
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}
