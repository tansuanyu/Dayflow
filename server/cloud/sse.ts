import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppState } from "../../shared/model";
import { HttpError } from "./errors";

type Client = { res: ServerResponse; pending: AppState | null; draining: boolean };

export class SseHub {
  private readonly clients = new Set<Client>();
  private readonly timer: NodeJS.Timeout;

  constructor(
    heartbeatMs: number,
    private readonly maximumClients = 20,
  ) {
    this.timer = setInterval(() => this.heartbeat(), heartbeatMs);
    this.timer.unref?.();
  }

  get size(): number {
    return this.clients.size;
  }

  add(request: IncomingMessage, response: ServerResponse, state: AppState): void {
    if (this.clients.size >= this.maximumClients) {
      throw new HttpError(429, "RATE_LIMIT", "云端事件连接数过多，请稍后重试", { headers: { "Retry-After": "30" } });
    }
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    response.write("retry: 3000\n\n");
    const client: Client = { res: response, pending: null, draining: false };
    this.clients.add(client);
    const remove = () => this.clients.delete(client);
    request.on("close", remove);
    response.on("close", remove);
    response.on("error", remove);
    this.writeState(client, state);
  }

  broadcast(state: AppState): void {
    for (const client of [...this.clients]) this.writeState(client, state);
  }

  shutdown(reason: string): void {
    clearInterval(this.timer);
    for (const client of [...this.clients]) {
      try {
        client.res.write(`event: shutdown\ndata: ${JSON.stringify({ reason })}\n\n`);
        client.res.end();
      } catch {
        // The client is already gone.
      }
    }
    this.clients.clear();
  }

  close(): void {
    clearInterval(this.timer);
    for (const client of [...this.clients]) {
      try {
        client.res.end();
      } catch {
        // The client is already gone.
      }
    }
    this.clients.clear();
  }

  private writeState(client: Client, state: AppState): void {
    if (client.res.writableEnded || client.res.destroyed) {
      this.clients.delete(client);
      return;
    }
    if (client.draining) {
      client.pending = state;
      return;
    }
    try {
      const writable = client.res.write(`id: ${state.version}\nevent: state\ndata: ${JSON.stringify({ state })}\n\n`);
      if (!writable) {
        client.draining = true;
        client.res.once("drain", () => {
          client.draining = false;
          const pending = client.pending;
          client.pending = null;
          if (pending) this.writeState(client, pending);
        });
      }
    } catch {
      this.clients.delete(client);
    }
  }

  private heartbeat(): void {
    const line = `: heartbeat ${new Date().toISOString()}\n\n`;
    for (const client of [...this.clients]) {
      if (client.res.writableEnded || client.res.destroyed) {
        this.clients.delete(client);
        continue;
      }
      try {
        client.res.write(line);
      } catch {
        this.clients.delete(client);
      }
    }
  }
}
