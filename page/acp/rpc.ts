/**
 * The requests this page sent to the agent and is waiting for. Several pages
 * may write to one agent (the same chat in two windows), so each page numbers
 * its requests from its own random base and never takes another page's answer.
 */
export interface RpcError { code: number; message: string; data?: unknown }

export class AcpRpcError extends Error {
  constructor(readonly error: RpcError) {
    super(error.message);
  }
}

type Pending = { resolve: (value: unknown) => void; reject: (error: unknown) => void };

/** A base below 2^50, so ids stay exact integers in JSON readers that use doubles. */
const randomBase = () => (1 + Math.floor(Math.random() * 2 ** 29)) * 2 ** 20;

export class AcpRpc {
  private nextId: number;
  private readonly pending = new Map<number, Pending>();

  constructor(private readonly write: (line: string) => Promise<void>, base = randomBase()) {
    this.nextId = base;
  }

  /** An id for a request that is written later, so that it can be noted down first. */
  reserveId(): number {
    return this.nextId++;
  }

  /** `onId` runs before the frame is written, so the caller can recognise it in the journal. */
  request<T = unknown>(method: string, params: unknown, onId?: (id: number) => void, reserved?: number): Promise<T> {
    const id = reserved ?? this.reserveId();
    onId?.(id);
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.write(frame({ id, method, params })).catch((error) => {
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  notify(method: string, params: unknown): Promise<void> {
    return this.write(frame({ method, params }));
  }

  /** Answers an agent request. */
  answer(id: number | string, body: { result: unknown } | { error: RpcError }): Promise<void> {
    return this.write(frame({ id, ...body }));
  }

  /** The agent answered request `id`; ignored when another page sent it. */
  settle(id: number | string, result: unknown, error?: RpcError): void {
    const pending = typeof id === "number" ? this.pending.get(id) : undefined;
    if (!pending) return;
    this.pending.delete(id as number);
    if (error) pending.reject(new AcpRpcError(error));
    else pending.resolve(result);
  }

  /** Fails every open request, for when the agent process ended. */
  close(reason: string): void {
    for (const [, pending] of this.pending) pending.reject(new AcpRpcError({ code: -32099, message: reason }));
    this.pending.clear();
  }
}

const frame = (message: object) => `${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`;
