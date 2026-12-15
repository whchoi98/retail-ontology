/**
 * JSON requests whose failures carry the API's own reasons.
 *
 * `lib/api-client.ts` throws a plain `Error` with the response text, which is
 * enough for the scenario pages. The definition pages (competency questions,
 * metrics, rules) and the ops console need more: a 422 lists what is wrong
 * with a definition, a 409 names the version someone else saved, and a 503
 * says the document store stopped answering. `ApiError` keeps those apart so
 * a page can show each next to the control that caused it.
 */
const BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? '';

export class ApiError extends Error {
  readonly status: number;
  /** Reasons from a 422 (`detail.problems`, or Pydantic's field errors). */
  readonly problems: string[];
  /** The stored version from a 409 (`detail.current_version`). */
  readonly currentVersion?: number;

  constructor(status: number, message: string, problems: string[] = [], currentVersion?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.problems = problems;
    this.currentVersion = currentVersion;
  }
}

type Detail =
  | string
  | { message?: string; problems?: unknown; current_version?: unknown }
  | { loc?: unknown[]; msg?: string }[];

async function errorFrom(path: string, r: Response): Promise<ApiError> {
  let detail: Detail | undefined;
  try {
    const body = (await r.json()) as { detail?: Detail };
    detail = body?.detail;
  } catch {
    detail = undefined;
  }
  if (typeof detail === 'string') return new ApiError(r.status, detail);
  if (Array.isArray(detail)) {
    // Pydantic field errors: "body.name: String should have at most 80 characters".
    const problems = detail.map((d) => {
      const where = Array.isArray(d.loc) ? d.loc.filter((p) => p !== 'body').join('.') : '';
      return where ? `${where}: ${d.msg ?? ''}` : String(d.msg ?? '');
    });
    return new ApiError(r.status, problems[0] ?? `${path} ${r.status}`, problems);
  }
  if (detail && typeof detail === 'object') {
    const problems = Array.isArray(detail.problems) ? detail.problems.map(String) : [];
    const version = typeof detail.current_version === 'number' ? detail.current_version : undefined;
    return new ApiError(r.status, detail.message ?? problems[0] ?? `${path} ${r.status}`, problems, version);
  }
  return new ApiError(r.status, `${path} ${r.status}`);
}

export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(`${BASE}/api${path}`, { signal });
  if (!r.ok) throw await errorFrom(path, r);
  return r.json();
}

export async function sendJson<T>(
  method: 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(`${BASE}/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  if (!r.ok) throw await errorFrom(path, r);
  return r.status === 204 ? (undefined as T) : r.json();
}

/** The sentence to show for a failed request. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
