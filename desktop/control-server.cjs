/* eslint-disable @typescript-eslint/no-require-imports -- Electron main process uses CommonJS for broad Windows runtime compatibility */
const { createServer } = require("node:net");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { mkdirSync, rmSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const MAX_REQUEST_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;

function createControlServer(options) {
  const { pipePath, tokenPath, getDataService, onClose, errorCode, log = () => undefined } = options;
  let server = null;
  let token = null;

  function issueToken() {
    token = randomBytes(32).toString("hex");
    mkdirSync(path.dirname(tokenPath), { recursive: true });
    writeFileSync(tokenPath, token, { encoding: "utf8", mode: 0o600 });
  }

  function authorized(candidate) {
    if (typeof candidate !== "string" || !token) return false;
    const given = Buffer.from(candidate, "utf8");
    const expected = Buffer.from(token, "utf8");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  function respond(socket, value, after) {
    if (socket.destroyed) return;
    socket.end(JSON.stringify(value), after);
  }

  function failure(socket, error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = typeof errorCode === "function" ? errorCode(error) : (error && error.code) || "INTERNAL";
    respond(socket, { ok: false, error: { code, message } });
  }

  async function handleMessage(socket, message) {
    if (message.trim() === "close") {
      socket.end("closing", () => onClose());
      return;
    }
    let request;
    try {
      request = JSON.parse(message);
    } catch {
      failure(socket, new Error("控制请求不是有效 JSON"));
      return;
    }
    if (!authorized(request && request.token)) {
      respond(socket, { ok: false, error: { code: "AUTHENTICATION", message: "控制令牌无效" } });
      return;
    }
    const dataService = getDataService();
    if (!dataService) {
      failure(socket, new Error("数据服务尚未就绪"));
      return;
    }
    try {
      if (request.op === "status") {
        respond(socket, { ok: true, status: dataService.getStatus() });
      } else if (request.op === "state") {
        respond(socket, { ok: true, state: await dataService.readState() });
      } else if (request.op === "execute") {
        if (!request.command || typeof request.command !== "object") throw new Error("缺少 command");
        respond(socket, { ok: true, result: await dataService.execute(request.command) });
      } else if (request.op === "close") {
        respond(socket, { ok: true, closing: true }, () => onClose());
      } else {
        throw new Error("不支持的控制操作");
      }
    } catch (error) {
      failure(socket, error);
    }
  }

  function onConnection(socket) {
    socket.setEncoding("utf8");
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy());
    let buffer = "";
    let handled = false;
    const finish = (message) => {
      if (handled) return;
      handled = true;
      void handleMessage(socket, message);
    };
    socket.on("data", (chunk) => {
      if (handled) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer, "utf8") > MAX_REQUEST_BYTES) {
        handled = true;
        respond(socket, { ok: false, error: { code: "VALIDATION", message: "控制请求过大" } });
        return;
      }
      const newline = buffer.indexOf("\n");
      if (newline >= 0) finish(buffer.slice(0, newline));
      else if (buffer.trim() === "close") finish("close");
    });
    socket.on("end", () => finish(buffer));
    socket.on("error", () => undefined);
  }

  return {
    start() {
      issueToken();
      server = createServer(onConnection);
      server.on("error", (error) => log(`Control pipe error: ${error.message}`));
      server.listen(pipePath);
    },
    close() {
      if (server) {
        server.close();
        server = null;
      }
      try {
        rmSync(tokenPath, { force: true });
      } catch {
        // Ignore cleanup failures; the next start overwrites the token.
      }
    },
  };
}

module.exports = { createControlServer };
