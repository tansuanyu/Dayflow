import { build } from "esbuild";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const common = { bundle: true, platform: "node", format: "cjs", target: "node22", sourcemap: false, logLevel: "info" };

await Promise.all([
  build({ ...common, entryPoints: [path.join(root, "server", "runtime-entry.ts")], outfile: path.join(root, "desktop", "generated", "data-ipc.cjs") }),
  build({ ...common, entryPoints: [path.join(root, "scripts", "task-cli.ts")], outfile: path.join(root, "desktop", "generated", "task-cli.cjs") }),
  build({ ...common, entryPoints: [path.join(root, "scripts", "dayflow-mcp.ts")], outfile: path.join(root, "desktop", "generated", "dayflow-mcp.cjs") }),
]);
