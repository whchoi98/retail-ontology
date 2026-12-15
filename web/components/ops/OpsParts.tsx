'use client';

// Shared pieces of the two ops pages that describe what the demo runs on:
// /ops/resources and /ops/stores. Both pages read one endpoint whose groups
// answer on their own, so the same three things recur: a state as the service
// reports it, the reason a group was not read, and a figure that is a dash
// when it was not read.

import { useCallback, useRef, useState } from 'react';
import { RefreshCcw } from 'lucide-react';

import { errorText } from '@/lib/http';
import { PROBE_REASON, type ProbeError } from '@/lib/ops-client';
import { useLatestRequest } from '@/lib/use-latest-request';

// ─── Loading ────────────────────────────────────────────────────────────────

/** One read-only endpoint: the latest call wins, and `retry` repeats it. */
export function useLoader<T>(fetcher: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatestRequest();
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;

  const load = useCallback(async () => {
    const isLatest = begin();
    setLoading(true);
    setError(null);
    try {
      const result = await fetchRef.current();
      if (isLatest()) setData(result);
    } catch (e) {
      if (isLatest()) setError(errorText(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [begin]);

  return { data, loading, error, load };
}

export function RefreshButton({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={loading} aria-busy={loading} className="btn btn-sm btn-secondary">
      {/* The dot is the only sign of a reload when data is already on screen. */}
      {loading ? <span className="live-dot" aria-hidden /> : <RefreshCcw strokeWidth={1.5} aria-hidden />}
      새로고침
    </button>
  );
}

export function Loading() {
  return (
    <p className="flex items-center gap-2 text-sm text-ink-400">
      <span className="live-dot" aria-hidden /> 불러오는 중
    </p>
  );
}

export function LoadError({ what, error, onRetry }: { what: string; error: string; onRetry: () => void }) {
  return (
    <div className="notice notice-bad flex items-center gap-3" role="alert">
      <span className="min-w-0 flex-1 break-words">{what} 불러오지 못했습니다. {error}</span>
      <button type="button" onClick={onRetry} className="btn btn-sm btn-secondary shrink-0">
        다시 시도
      </button>
    </div>
  );
}

/** The refresh control and when the figures on the page were read. The API
 *  keeps a result for `ttl` seconds, so a refresh inside that time shows the
 *  same reading: the line says so instead of looking stuck. */
export function ReadBar({
  onRefresh, loading, checkedAt, ttl,
}: { onRefresh: () => void; loading: boolean; checkedAt?: string | null; ttl?: number | null }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <RefreshButton onClick={onRefresh} loading={loading} />
      {checkedAt && (
        <span className="font-mono text-2xs text-ink-500">
          조회 시각 {fmtLocal(checkedAt)}
          {ttl ? `, 같은 결과를 ${ttl}초 동안 돌려줍니다` : ''}
        </span>
      )}
    </div>
  );
}

// ─── Layout ─────────────────────────────────────────────────────────────────

export function Section({ title, meta, children }: { title: string; meta?: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="label">{title}</h2>
        {meta && <span className="min-w-0 truncate font-mono text-2xs text-ink-500" title={meta}>{meta}</span>}
      </div>
      {children}
    </section>
  );
}

/** A card with a title row: the name of one resource or one read, and its state. */
export function Panel({
  title, sub, state, children,
}: { title: string; sub?: string | null; state?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="card min-w-0">
      <div className="flex h-10 items-center gap-2 border-b border-ink-700 px-3">
        <h3 className="text-sm text-ink-100 whitespace-nowrap">{title}</h3>
        {sub && <span className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-500" title={sub}>{sub}</span>}
        {!sub && <span className="flex-1" />}
        {state}
      </div>
      {children}
    </div>
  );
}

/** Label and value rows inside a panel. */
export function Facts({ rows }: { rows: { label: string; value: React.ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 px-3 py-3 text-xs">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-ink-500 whitespace-nowrap">{row.label}</dt>
          <dd className="min-w-0 break-words text-ink-100">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A name, an id or a version as the service spells it. */
export function Mono({ children }: { children: React.ReactNode }) {
  return <span className="font-mono text-2xs text-ink-300 break-all">{children}</span>;
}

// ─── States ─────────────────────────────────────────────────────────────────

type Tone = 'ok' | 'warn' | 'bad';
const BADGE: Record<Tone, string> = { ok: 'badge badge-ok', warn: 'badge badge-warn', bad: 'badge badge-bad' };

/** `steady` is the state a healthy resource rests in. Anything else is either
 *  on its way there (warn) or a state the service names as failed (bad). */
export function toneOf(state: string, steady: readonly string[]): Tone {
  if (steady.includes(state)) return 'ok';
  return /fail|inaccessible|incompatible|inactive|stopped|delet/i.test(state) ? 'bad' : 'warn';
}

/** The state word as the service reports it; the colour says how to read it. */
export function StateBadge({ state, steady }: { state?: string | null; steady: readonly string[] }) {
  if (!state) return <span className="text-ink-500">-</span>;
  return <span className={BADGE[toneOf(state, steady)]}>{state}</span>;
}

/** Why a group, or one read of a group, has nothing to show. */
export function ReasonNotice({ what, reason }: { what: string; reason: ProbeError }) {
  // "Not configured" is how this environment is set up, not a fault.
  const tone = reason === 'not_configured' ? 'notice' : 'notice notice-warn';
  return (
    <p role="status" className={tone}>
      {what} 읽지 못했습니다. {PROBE_REASON[reason]}.
    </p>
  );
}

/** The same, short enough for a table cell or a figure's caption. */
export function reasonText(reason: ProbeError | null | undefined): string | undefined {
  return reason ? PROBE_REASON[reason] : undefined;
}

// ─── Formats ────────────────────────────────────────────────────────────────

/** Local date and time of an ISO 8601 instant: 12-15 14:05:09. A missing or
 *  unreadable instant is a dash. */
export function fmtLocal(iso: string | null | undefined): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '-';
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** A yes or no the service reported; not read is a dash. */
export function fmtOnOff(value: boolean | null | undefined): string {
  return value == null ? '-' : value ? '사용' : '사용 안 함';
}

/** `part` of `total` as a 0..100 width for a `meter`. */
export function sharePct(part: number, total: number | null | undefined): number {
  return total && total > 0 ? Math.min(100, Math.max(0, (part / total) * 100)) : 0;
}
