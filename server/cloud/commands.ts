import { ValidationError } from "../store";

const remoteDisallowedCommands = new Set(["photo.batchScan", "photo.batchProcessNext"]);

export function assertRemoteCommand(command: { type?: unknown }): void {
  if (typeof command.type === "string" && remoteDisallowedCommands.has(command.type)) {
    throw new ValidationError("云端模式暂不支持按本地目录批量导入，请使用单张导入");
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? value as Record<string, unknown> : null;
}

/** Keep server filesystem paths out of API responses. */
export function sanitizeCommandResult(commandType: string, result: unknown): unknown {
  if (commandType === "maintenance.createBackup") {
    const record = asRecord(result);
    return record ? { name: record.name, createdAt: record.createdAt } : result;
  }
  if (commandType === "maintenance.restoreBackup") {
    const record = asRecord(result);
    if (!record) return result;
    const safety = asRecord(record.safetyBackup);
    return {
      safetyBackup: safety ? { name: safety.name, createdAt: safety.createdAt } : null,
      version: record.version,
    };
  }
  return result;
}

/** Serializes state reads with writes so a restore cannot interleave with a command. */
export class CommandGate {
  private queue: Promise<unknown> = Promise.resolve();

  run<T>(operation: () => Promise<T> | T): Promise<T> {
    const next = this.queue.then(operation, operation);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }
}
