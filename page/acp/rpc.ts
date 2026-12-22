/**
 * The requests this page sent to the agent and is waiting for. Several pages
 * may write to one agent (the same chat in two windows), so each page numbers
 * its requests from its own random base and never takes another page's answer.
 */
export interface RpcError { code: number; message: string; data?: unknown }

/** What a provider put in an error's `data`: its words when it wrote some, else the data as JSON; "" when it says nothing. */
export function errorDetail({ message, data }: RpcError): string {
  let detail = "";
  if (typeof data === "string") detail = data;
  else if (data && typeof data === "object") {
    const fields = data as Record<string, unknown>;
    const named = [fields.details, fields.detail, fields.message, fields.error, fields.reason].find((v) => typeof v === "string" && v.trim());
    if (named) detail = named as string;
    else if (Object.values(fields).some((v) => v !== null && v !== "")) detail = JSON.stringify(data);
  } else if (data !== undefined && data !== null) detail = String(data);
  detail = detail.trim();
  if (detail === message.trim()) return "";
  return detail.length > 1000 ? `${detail.slice(0, 1000)}…` : detail;
}

/** An error in full, for the person: the message, the code, and the provider's own detail, or that it gave none. */
export function errorText(error: RpcError): string {
  const detail = errorDetail(error);
  if (detail) return `${error.message} (${error.code}): ${detail}`;
  // "Internal error" is the protocol's own wording: alone it says nothing, so say that nothing more came.
  return /^internal error\.?$/i.test(error.message.trim()) ? `${error.message} (${error.code}). The provider gave no reason.` : error.message;
}

export class AcpRpcError extends Error {
  constructor(readonly error: RpcError) {
    super(errorText(error));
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
