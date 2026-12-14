/** Minimal Paperclip REST client. Local trusted mode needs no auth; a bearer token can be passed for authenticated mode. */
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface PaperclipApi {
  request<T = unknown>(method: HttpMethod, route: string, body?: unknown): Promise<T>;
}

export class PaperclipHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly method: string,
    public readonly route: string,
    public readonly body: string,
  ) {
    super(`${method} ${route} -> ${status} ${body.slice(0, 400)}`);
    this.name = 'PaperclipHttpError';
  }
}

export class PaperclipClient implements PaperclipApi {
  constructor(
    private readonly base = 'http://127.0.0.1:3100/api',
    private readonly token?: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async request<T = unknown>(method: HttpMethod, route: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    const res = await this.fetchImpl(this.base + route, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    if (!res.ok) throw new PaperclipHttpError(res.status, method, route, text);
    return (text ? JSON.parse(text) : null) as T;
  }
}

/** Paperclip list endpoints return either a bare array or `{ items | <name>: [] }`; normalise. */
export function asList<T>(value: unknown, key?: string): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === 'object') {
    const o = value as Record<string, unknown>;
    if (key && Array.isArray(o[key])) return o[key] as T[];
    if (Array.isArray(o.items)) return o.items as T[];
  }
  return [];
}
