import { access, mkdtemp, rm, statfs } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createDesktopDataService } from "../desktop/data-ipc";
import { openDayflowDatabase } from "../server/database/database";
import { importYamlDirectoryToDatabase } from "../server/database/yaml-import";
import { validateDatabaseState } from "../server/database/state";
import { activateSqliteRuntime, resolveRuntimeStorage } from "../server/runtime-storage";
import { readValidatedDataDirectory, resolveDefaultDataDir, ValidationError } from "../server/store";

type DatabaseInspection = {
  exists: boolean;
  valid: boolean;
  version: string | null;
  schemaVersion: number | null;
  migratedFromYamlVersion: string | null;
  counts: { tasks: number; projects: number; history: number; achievements: number } | null;
};

function yamlCounts(documents: Awaited<ReturnType<typeof readValidatedDataDirectory>>["documents"]) {
  return {
    tasks: documents.tasks.tasks.length,
    projects: documents.projects.projects.length,
    history: documents.history.events.length,
    achievements: documents.achievements.achievements.length,
  };
}

async function inspectDatabase(databasePath: string): Promise<DatabaseInspection> {
  const database = openDayflowDatabase({ path: databasePath, readOnly: true });
  try {
    const state = validateDatabaseState(database);
    const meta = database.connection.prepare("SELECT migrated_from_yaml_version AS migratedFromYamlVersion FROM app_meta WHERE id = 1").get() as { migratedFromYamlVersion: string | null };
    return {
      exists: true,
      valid: true,
      version: state.version,
      schemaVersion: database.schemaVersion,
      migratedFromYamlVersion: meta.migratedFromYamlVersion,
      counts: state.counts,
    };
  } finally {
    database.close();
  }
}

async function dryRunYamlImport(dataDir: string) {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-migration-readiness-"));
  const database = openDayflowDatabase({ path: path.join(temporaryRoot, "dayflow.sqlite3") });
  try {
    const result = await importYamlDirectoryToDatabase(dataDir, database);
    return {
      exists: false,
      valid: result.valid,
      version: result.version,
      schemaVersion: result.schemaVersion,
      migratedFromYamlVersion: result.yamlVersion,
      counts: result.counts,
    } satisfies DatabaseInspection;
  } finally {
    database.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

async function main() {
  const activate = process.argv.includes("--activate");
  const confirmed = process.argv.includes("--confirm");
  if (activate && !confirmed) throw new ValidationError("正式迁移必须同时提供 --activate --confirm");

  const dataDir = resolveDefaultDataDir();
  const backupRoot = path.resolve(process.env.DAYFLOW_BACKUP_DIR || path.join(dataDir, "..", "backups"));
  const yaml = await readValidatedDataDirectory(dataDir);
  let runtime = await resolveRuntimeStorage({ dataDir, environment: {} });
  const disk = await statfs(dataDir);
  let databaseExists = true;
  try {
    await access(runtime.databasePath);
  } catch {
    databaseExists = false;
  }
  let database = databaseExists ? await inspectDatabase(runtime.databasePath) : await dryRunYamlImport(dataDir);

  const sourceMatches = database.migratedFromYamlVersion === yaml.version;
  const ready = database.valid && sourceMatches;
  if (activate) {
    if (runtime.engine === "sqlite") {
      if (!ready) throw new ValidationError("当前 SQLite 配置与 YAML 迁移来源不一致，请停止写入并检查备份");
    } else {
      if (!ready) throw new ValidationError("迁移预检未通过，未写入运行时配置");
      const service = await createDesktopDataService({ dataDir, backupRoot, storageMode: "sqlite", databasePath: runtime.databasePath, watchFiles: false });
      try {
        await service.execute({ type: "validate" });
      } finally {
        service.dispose();
      }
      await activateSqliteRuntime(dataDir);
      runtime = await resolveRuntimeStorage({ dataDir, environment: {} });
      database = await inspectDatabase(runtime.databasePath);
    }
  }

  console.log(JSON.stringify({
    ready,
    activated: runtime.engine === "sqlite" && runtime.source === "marker",
    action: activate ? "activate" : "check",
    dataDir,
    backupRoot,
    runtime: { backend: runtime.backend, engine: runtime.engine, source: runtime.source, databasePath: runtime.databasePath },
    yaml: { version: yaml.version, counts: yamlCounts(yaml.documents) },
    database,
    checks: {
      yamlValid: true,
      databaseValid: database.valid,
      sourceVersionMatches: sourceMatches,
      freeDiskBytes: disk.bavail * disk.bsize,
    },
  }, null, 2));
}

void main().catch((error) => {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
});
