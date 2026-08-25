import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { importYamlDirectoryToDatabase, openDayflowDatabase } from "../server/database";
import { resolveDefaultDataDir } from "../server/store";

async function main() {
  const sourceDirectory = resolveDefaultDataDir();
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "dayflow-database-dry-run-"));
  const database = openDayflowDatabase({ path: path.join(temporaryRoot, "dayflow.sqlite3") });
  try {
    const result = await importYamlDirectoryToDatabase(sourceDirectory, database);
    console.log(JSON.stringify({
      valid: result.valid,
      status: result.status,
      yamlVersion: result.yamlVersion,
      databaseVersion: result.version,
      schemaVersion: result.schemaVersion,
      counts: result.counts,
    }, null, 2));
  } finally {
    database.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

void main().catch((error) => {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }, null, 2));
  process.exitCode = 1;
});
