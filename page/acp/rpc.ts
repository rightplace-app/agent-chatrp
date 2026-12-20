/**
 * A minimal ACP (JSON-RPC 2.0 over newline-delimited JSON) client endpoint:
 * requests with ids, notifications, and requests from the agent. Strict ACP,
 * no per-agent branches (design §1.3).
 */
export interface RpcError { code: number; message: string; data?: unknown }

export class AcpRpcError extends Error {
  constructor(readonly error: RpcError) {
    super(error.message);
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void };

export interface AcpHandlers {
  /** `session/update` and other notifications from the agent. */
  notification(method: string, params: unknown): void;
  /** Requests from the agent (`session/request_permission`, ...). Throw an `AcpRpcError` to answer with an error. */
  request(method: string, params: unknown): Promise<unknown>;
}

export class AcpRpc {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly write: (line: string) => Promise<void>, private readonly handlers: AcpHandlers) {}

  request<T = unknown>(method: string, params: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`).catch((error) => {
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  notify(method: string, params: unknown): Promise<void> {
    return this.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  /** Fails every open request, for when the agent process ended. */
  close(reason: string): void {
    for (const [, pending] of this.pending) pending.reject(new AcpRpcError({ code: -32099, message: reason }));
    this.pending.clear();
  }

  /** One line of agent stdout. Lines that are not JSON-RPC are ignored. */
  handleLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== "object") return;
    const id = message.id as number | string | undefined;
    const method = typeof message.method === "string" ? message.method : null;
    if (method && id !== undefined && id !== null) {
      void this.answer(id, method, message.params);
      return;
    }
    if (method) {
      this.handlers.notification(method, message.params);
      return;
    }
    if (typeof id === "number") {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      if (message.error) pending.reject(new AcpRpcError(message.error as RpcError));
      else pending.resolve(message.result);
    }
  }

  private async answer(id: number | string, method: string, params: unknown): Promise<void> {
    try {
      const result = await this.handlers.request(method, params);
      await this.write(`${JSON.stringify({ jsonrpc: "2.0", id, result: result ?? null })}\n`);
    } catch (error) {
      const rpc = error instanceof AcpRpcError ? error.error : { code: -32603, message: String(error) };
      await this.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: rpc })}\n`).catch(() => {});
    }
  }
}
