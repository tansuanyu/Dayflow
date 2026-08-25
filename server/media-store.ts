import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { ValidationError } from "./store";

export interface MediaObjectStore {
  put(objectKey: string, content: Buffer): Promise<void>;
  read(objectKey: string): Promise<Buffer>;
  remove(objectKey: string): Promise<void>;
}

export class LocalMediaObjectStore implements MediaObjectStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = path.resolve(root);
  }

  private resolveObjectKey(objectKey: string) {
    if (!objectKey || path.isAbsolute(objectKey) || objectKey.includes("\\") || objectKey.split("/").some((segment) => !segment || segment === "." || segment === "..")) {
      throw new ValidationError("媒体对象 key 无效");
    }
    const target = path.resolve(this.root, ...objectKey.split("/"));
    const relative = path.relative(this.root, target);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new ValidationError("媒体对象 key 超出存储根目录");
    return target;
  }

  private async assertPathHasNoLinks(objectKey: string, includeLeaf: boolean) {
    const segments = objectKey.split("/");
    let current = this.root;
    for (const segment of segments.slice(0, includeLeaf ? undefined : -1)) {
      current = path.join(current, segment);
      const stats = await lstat(current).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (stats?.isSymbolicLink()) throw new ValidationError("媒体对象路径包含不允许的链接");
    }
  }

  async put(objectKey: string, content: Buffer) {
    const target = this.resolveObjectKey(objectKey);
    await this.assertPathHasNoLinks(objectKey, false);
    await mkdir(path.dirname(target), { recursive: true });
    await this.assertPathHasNoLinks(objectKey, false);
    await writeFile(target, content, { flag: "wx" });
  }

  async read(objectKey: string) {
    const target = this.resolveObjectKey(objectKey);
    await this.assertPathHasNoLinks(objectKey, true);
    return readFile(target);
  }

  async remove(objectKey: string) {
    const target = this.resolveObjectKey(objectKey);
    await this.assertPathHasNoLinks(objectKey, true);
    await rm(target, { force: true });
  }
}
