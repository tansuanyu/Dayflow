import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { createDataService } from "../data-service";
import { imageProcessor } from "../image-processor.cjs";
import { loadServerConfig } from "./config";
import { createCloudHttpServer } from "./http";

const lockFilename = ".dayflow-server.lock";

async function acquireLock(dataDir: string): Promise<string> {
  const lockFile = path.join(dataDir, lockFilename);
  const write = () => writeFile(
    lockFile,
    `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() })}\n`,
    { encoding: "utf8", flag: "wx", mode: 0o600 },
  );
  try {
    await write();
    return lockFile;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  let stale = false;
  try {
    const content = JSON.parse(await readFile(lockFile, "utf8")) as { pid?: unknown };
    const pid = Number(content.pid);
    if (!Number.isInteger(pid) || pid <= 0) stale = true;
    else {
      try {
        process.kill(pid, 0);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") stale = true;
      }
    }
  } catch {
    stale = true;
  }
  if (!stale) throw new Error(`Dayflow API 已在运行，锁文件：${lockFile}`);
  await rm(lockFile, { force: true });
  await write();
  return lockFile;
}

async function main(): Promise<void> {
  process.umask(0o027);
  const config = await loadServerConfig();
  await mkdir(config.dataDir, { recursive: true });
  await mkdir(config.backupDir, { recursive: true });
  if (!existsSync(config.databasePath)) {
    console.log(`Initializing empty Dayflow database at ${config.databasePath}`);
  }
  const lockFile = await acquireLock(config.dataDir);

  const service = await createDataService({
    dataDir: config.dataDir,
    backupRoot: config.backupDir,
    databasePath: config.databasePath,
    storageMode: "sqlite",
    watchFiles: false,
    imageProcessor,
    bootstrapEmptyDatabase: true,
  });

  const cloud = createCloudHttpServer({ service, config });
  const address = await cloud.listen();
  console.log(`Dayflow API listening on http://${address.host}:${address.port} data=${config.dataDir}`);

  let stopping = false;
  const shutdown = async (reason: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`Dayflow API shutting down (${reason})`);
    const force = setTimeout(() => process.exit(1), 15_000);
    force.unref();
    try {
      await cloud.close(reason);
    } finally {
      service.dispose();
      await rm(lockFile, { force: true }).catch(() => undefined);
      clearTimeout(force);
      process.exit(0);
    }
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("uncaughtException", (error) => {
    console.error(`Uncaught exception: ${error.stack || error.message}`);
    void shutdown("uncaughtException");
  });
  process.on("unhandledRejection", (error) => {
    console.error(`Unhandled rejection: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  });
}

void main().catch((error) => {
  console.error(`Dayflow API failed to start: ${error instanceof Error ? error.stack || error.message : String(error)}`);
  process.exit(1);
});
