'use client';

// Operations console: read-only views of what the demo is running on
// (api/routers/ops.py). One route, five areas; the titles are the sidebar
// labels.

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { RefreshCcw } from 'lucide-react';

import * as api from '@/lib/api-client';
import { DomainGlyph } from '@/components/graph/DomainGlyph';
import { KpiStrip } from '@/components/KpiStrip';
import { PageHeader } from '@/components/PageHeader';
import { fmtInt, fmtPct } from '@/lib/format';
import { domainOf } from '@/lib/ontology-meta';
import { useLatestRequest } from '@/lib/use-latest-request';

const AREAS: Record<string, { title: string; meta: string }> = {
  ingest: {
    title: '데이터 적재',
    meta: 'Neptune 레이블별 노드 수와 관계 유형별 엣지 수, OpenSearch Serverless 문서 수',
  },
  guardrail: {
    title: '가드레일',
    meta: 'API 서비스 CloudWatch 로그에서 guardrail, intervention, scrub 키워드로 찾은 이벤트',
  },
  memory: {
    title: '메모리 히스토리',
    meta: 'AgentCore Memory, 세션의 단기 이벤트(역할, 액터, 본문)',
  },
  eval: {
    title: '평가 결과',
    meta: '검색 질의 30개, 상위 5건에 기대 키워드가 하나라도 있으면 통과, 결과는 10분 캐시',
  },
  trace: {
    title: '도구 호출 트레이스',
    meta: '대화형 에이전트의 도구 호출 기록, API 인스턴스 메모리 버퍼(최대 200건)에서 최근 100건',
  },
};

export default function OpsPage() {
  const params = useParams<{ area: string }>();
  const area = AREAS[params.area];
  return (
    <>
      <PageHeader title={area?.title ?? params.area} meta={area?.meta} />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        {params.area === 'ingest' && <IngestView />}
        {params.area === 'guardrail' && <GuardrailView />}
        {params.area === 'memory' && <MemoryView />}
        {params.area === 'eval' && <EvalView />}
        {params.area === 'trace' && <TraceView />}
        {!area && <p className="notice">「{params.area}」 운영 화면은 없습니다</p>}
      </div>
    </>
  );
}

// ─── Loading ────────────────────────────────────────────────────────────────

/** One read-only endpoint: latest call wins, and `retry` repeats the last call. */
function useLoader<A extends unknown[], T>(fetcher: (...args: A) => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatestRequest();
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const lastArgs = useRef<A | null>(null);

  const load = useCallback(async (...args: A) => {
    lastArgs.current = args;
    const isLatest = begin();
    setLoading(true);
    setError(null);
    try {
      const result = await fetchRef.current(...args);
      if (isLatest()) setData(result);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [begin]);

  const retry = useCallback(() => {
    if (lastArgs.current) load(...lastArgs.current);
  }, [load]);

  return { data, loading, error, load, retry };
}

/** Local date and time of an event: 12-13 14:05:09. */
function fmtStamp(ms: number): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

// ─── Ingest ─────────────────────────────────────────────────────────────────

function IngestView() {
  const { data, loading, error, load, retry } = useLoader(api.opsIngest);
  useEffect(() => { load(); }, [load]);

  // The API returns node labels and edge types in one map; edge types are
  // prefixed with ':'.
  const entries = Object.entries(data?.neptune ?? {}).sort((a, b) => b[1] - a[1]);
  const nodes = entries.filter(([k]) => !k.startsWith(':'));
  const edges = entries.filter(([k]) => k.startsWith(':'));
  const sum = (rows: [string, number][]) => rows.reduce((total, [, n]) => total + n, 0);

  return (
    <>
      <div className="flex items-center gap-2">
        <RefreshButton onClick={() => load()} loading={loading} />
      </div>

      {error && <LoadError what="적재 현황을" error={error} onRetry={retry} />}
      {!data && loading && <Loading />}

      {data && (
        <>
          <Section title="OpenSearch Serverless">
            <KpiStrip kpis={[
              { label: '문서 수', value: fmtInt(data.opensearch_docs) },
              { label: '인덱스', value: data.opensearch_index },
            ]} />
          </Section>

          <Section title="Neptune 노드" meta={`레이블 ${nodes.length}개, 합계 ${fmtInt(sum(nodes))}개`}>
            {nodes.length === 0 ? (
              <p className="notice">Neptune에서 노드 수를 가져오지 못했습니다. API 로그를 확인하세요.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                {nodes.map(([label, count]) => (
                  <div key={label} className="card min-w-0 px-3 py-2">
                    <div className="flex items-center gap-2 text-2xs text-ink-500">
                      <DomainGlyph domain={domainOf(label)} size={10} />
                      <span className="truncate font-mono" title={label}>{label}</span>
                    </div>
                    <div className="mt-1 text-sm text-ink-100 tabular-nums">{fmtInt(count)}</div>
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section title="Neptune 엣지" meta={`관계 유형 ${edges.length}개, 합계 ${fmtInt(sum(edges))}개`}>
            {edges.length === 0 ? (
              <p className="notice">Neptune에서 엣지 수를 가져오지 못했습니다. API 로그를 확인하세요.</p>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                {edges.map(([type, count]) => (
                  <div key={type} className="card min-w-0 px-3 py-2">
                    <div className="truncate font-mono text-2xs text-ink-500" title={type.slice(1)}>
                      {type.slice(1)}
                    </div>
                    <div className="mt-1 text-sm text-ink-100 tabular-nums">{fmtInt(count)}</div>
                  </div>
                ))}
              </div>
            )}
          </Section>
        </>
      )}
    </>
  );
}

// ─── Guardrail ──────────────────────────────────────────────────────────────

const WINDOWS: { minutes: number; label: string }[] = [
  { minutes: 15, label: '15분' },
  { minutes: 60, label: '1시간' },
  { minutes: 360, label: '6시간' },
  { minutes: 1440, label: '24시간' },
];

const GUARDRAIL_LIMIT = 50;

function GuardrailView() {
  const [minutes, setMinutes] = useState(60);
  const { data, loading, error, load, retry } = useLoader(
    (m: number) => api.opsGuardrail(m, GUARDRAIL_LIMIT),
  );
  useEffect(() => { load(minutes); }, [load, minutes]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <RefreshButton onClick={() => load(minutes)} loading={loading} />
        <div className="seg" role="group" aria-label="조회 기간">
          {WINDOWS.map((w) => (
            <button
              key={w.minutes}
              type="button"
              aria-pressed={minutes === w.minutes}
              onClick={() => setMinutes(w.minutes)}
            >
              최근 {w.label}
            </button>
          ))}
        </div>
        {data && (
          <span className="text-xs text-ink-500">
            가드레일 ID <span className="font-mono text-ink-300">{data.bedrock_guardrail_id}</span>
          </span>
        )}
      </div>

      {error && <LoadError what="가드레일 로그를" error={error} onRetry={retry} />}
      {!data && loading && <Loading />}

      {data && data.events.length === 0 && (
        <p className="notice">이 기간에 가드레일 키워드가 있는 로그가 없습니다</p>
      )}

      {data && data.events.length > 0 && (
        <Section title="로그 이벤트" meta={`${data.events.length}건, 최대 ${GUARDRAIL_LIMIT}건까지 표시`}>
          <ul className="card">
            {data.events.map((e, i) => (
              <li key={i} className="flex gap-3 border-t border-ink-700 px-4 py-2 first:border-t-0">
                <span className="shrink-0 font-mono text-2xs leading-5 text-ink-500 tabular-nums">
                  {fmtStamp(e.timestamp)}
                </span>
                <span className="min-w-0 whitespace-pre-wrap break-all font-mono text-xs leading-5 text-ink-200">
                  {e.message}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

// ─── Memory ─────────────────────────────────────────────────────────────────

// AgentCore Memory stores the role in upper case (api/services/memory.py).
const ROLE_LABEL: Record<string, string> = {
  user: '사용자', assistant: '에이전트', tool: '도구', other: '기타',
};

function MemoryView() {
  const [sid, setSid] = useState('');
  const { data, loading, error, load, retry } = useLoader(
    (sessionId?: string) => api.opsMemory(sessionId, 30),
  );
  // Without a session the API answers with the memory id alone.
  useEffect(() => { load(undefined); }, [load]);

  return (
    <>
      <form
        onSubmit={(e) => { e.preventDefault(); load(sid.trim() || undefined); }}
        className="flex gap-2"
      >
        <input
          value={sid}
          onChange={(e) => setSid(e.target.value)}
          placeholder="세션 ID 입력"
          aria-label="세션 ID"
          className="field min-w-0 flex-1 font-mono"
        />
        <button type="submit" disabled={loading} className="btn btn-primary">조회</button>
      </form>

      {error && <LoadError what="메모리 이벤트를" error={error} onRetry={retry} />}
      {!data && loading && <Loading />}

      {data && (
        <section>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h2 className="label">메모리</h2>
            <span className="font-mono text-2xs text-ink-400">{data.memory_id}</span>
            {data.session_id && <span className="sku-tag">{data.session_id}</span>}
            {data.session_id && (
              <span className="font-mono text-2xs text-ink-500">이벤트 {data.events.length}건</span>
            )}
          </div>

          {!data.session_id && (
            <p className="notice">
              대화형 에이전트 화면에서 만든 세션의 ID를 입력하면 그 세션에 저장된 단기 이벤트를 보여 줍니다.
              세션 ID는{' '}
              <Link href="/ops/trace" className="text-accent-400 hover:text-accent-200">도구 호출 트레이스</Link>
              에서 확인할 수 있습니다.
            </p>
          )}
          {data.session_id && data.events.length === 0 && (
            <p className="notice">이 세션에 저장된 이벤트가 없습니다</p>
          )}

          {data.events.length > 0 && (
            <ul className="card">
              {data.events.map((e, i) => (
                <li key={i} className="border-t border-ink-700 px-4 py-3 first:border-t-0">
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-2xs text-ink-500">
                    <span className="tag">{e.role ? ROLE_LABEL[e.role.toLowerCase()] ?? e.role : '-'}</span>
                    <span className="font-mono">{e.actor_id ?? '-'}</span>
                    <span className="font-mono">{e.event_timestamp || '-'}</span>
                  </div>
                  <p className="whitespace-pre-wrap break-words text-sm leading-6 text-ink-100">
                    {e.text ?? <span className="text-ink-500">본문 없음</span>}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
    </>
  );
}

// ─── Eval ───────────────────────────────────────────────────────────────────

function EvalView() {
  const { data, loading, error, load, retry } = useLoader((run: boolean) => api.opsEval(run));
  useEffect(() => { load(false); }, [load]);

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <RefreshButton onClick={() => load(false)} loading={loading} />
        <button type="button" onClick={() => load(true)} disabled={loading} className="btn btn-sm btn-primary">
          지금 다시 실행
        </button>
        {loading ? (
          <span className="flex items-center gap-2 text-xs text-ink-400">
            <span className="live-dot" aria-hidden />
            캐시가 없거나 다시 실행하면 질의를 모두 검색하므로 30초 이상 걸릴 수 있습니다
          </span>
        ) : data && (
          <span className="font-mono text-2xs text-ink-500">집계 시각 {fmtStamp(data.cached_at_unix * 1000)}</span>
        )}
      </div>

      {error && <LoadError what="평가 결과를" error={error} onRetry={retry} />}

      {data && (
        <>
          <KpiStrip kpis={[
            { label: '통과율', value: fmtPct(data.pass_rate, 0), delta: `${data.total}개 중 ${data.passes}개 통과` },
            { label: '통과한 질의', value: `${fmtInt(data.passes)}개`, delta: `전체 ${fmtInt(data.total)}개` },
            { label: '평균 응답 시간', value: `${fmtInt(data.avg_latency_ms)}ms`, delta: '질의 1건의 검색 시간' },
          ]} />

          <section className="card overflow-hidden">
            <div className="flex h-10 items-center gap-2 border-b border-ink-700 px-4">
              <h2 className="label">검색 질의</h2>
              <span className="font-mono text-2xs text-ink-500">{data.rows.length}개</span>
            </div>
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>결과</th>
                    <th>질의</th>
                    <th>기대 키워드</th>
                    <th className="num">검색 결과</th>
                    <th className="num">응답 시간</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => (
                    <tr key={r.q} className="is-row">
                      <td>
                        {r.error
                          ? <span className="badge badge-warn">오류</span>
                          : r.passed
                            ? <span className="badge badge-ok">통과</span>
                            : <span className="badge badge-bad">실패</span>}
                      </td>
                      <td>
                        <div>{r.q}</div>
                        {r.error && (
                          <div className="mt-1 max-w-xl truncate text-2xs text-ink-500" title={r.error}>{r.error}</div>
                        )}
                      </td>
                      <td><span className="text-ink-400">{r.keywords.join(', ')}</span></td>
                      <td className="num tabular-nums"><span className="text-ink-300">{fmtInt(r.hit_count)}건</span></td>
                      <td className="num tabular-nums"><span className="text-ink-300">{fmtInt(r.latency_ms)}ms</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}

// ─── Trace ──────────────────────────────────────────────────────────────────

const TRACE_LIMIT = 100;

function TraceView() {
  const { data, loading, error, load, retry } = useLoader(() => api.opsTrace(TRACE_LIMIT));
  const [filter, setFilter] = useState('');
  useEffect(() => { load(); }, [load]);

  const needle = filter.trim().toLowerCase();
  const events = data?.events ?? [];
  const shown = needle
    ? events.filter((e) =>
        e.tool.toLowerCase().includes(needle) ||
        e.session_id.toLowerCase().includes(needle) ||
        e.actor_id.toLowerCase().includes(needle))
    : events;

  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <RefreshButton onClick={() => load()} loading={loading} />
        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="도구, 세션, 액터로 걸러 보기"
          aria-label="트레이스 필터"
          className="field field-sm w-64"
        />
        {data && (
          <span className="ml-auto font-mono text-2xs text-ink-500">
            {needle ? `${fmtInt(data.total)}건 중 ${fmtInt(shown.length)}건` : `${fmtInt(data.total)}건`}
          </span>
        )}
      </div>

      <p className="text-xs leading-5 text-ink-500">
        요청이 도달한 API 인스턴스의 기록만 보이므로 새로고침하면 목록이 달라질 수 있습니다. 인스턴스가 재시작하면 기록은 지워집니다.
      </p>

      {error && <LoadError what="트레이스를" error={error} onRetry={retry} />}
      {!data && loading && <Loading />}

      {data && events.length === 0 && (
        <p className="notice">
          기록된 도구 호출이 없습니다.{' '}
          <Link href="/chat" className="text-accent-400 hover:text-accent-200">대화형 에이전트</Link>
          에 질문하면 호출한 도구가 여기에 쌓입니다.
        </p>
      )}
      {data && events.length > 0 && shown.length === 0 && (
        <p className="notice">필터에 맞는 호출이 없습니다</p>
      )}

      {shown.length > 0 && (
        <ul className="card">
          {shown.map((e, i) => (
            <li key={`${e.ts}-${i}`} className="border-t border-ink-700 px-4 py-3 first:border-t-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-mono text-xs text-ink-100">{e.tool}</span>
                <span className="font-mono text-2xs text-ink-500 tabular-nums">{fmtStamp(e.ts * 1000)}</span>
                <span className="ml-auto flex min-w-0 items-center gap-2">
                  {e.session_id && <span className="sku-tag" title={e.session_id}>{e.session_id}</span>}
                  <span className="text-2xs text-ink-500">
                    액터 <span className="font-mono text-ink-400">{e.actor_id}</span>
                  </span>
                </span>
              </div>
              <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all font-mono text-2xs leading-4 text-ink-400">
                {JSON.stringify(e.input, null, 2)}
              </pre>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ─── Shared pieces ──────────────────────────────────────────────────────────

function Section({ title, meta, children }: { title: string; meta?: string; children: React.ReactNode }) {
  return (
    <section>
      <div className="mb-2 flex items-baseline gap-2">
        <h2 className="label">{title}</h2>
        {meta && <span className="font-mono text-2xs text-ink-500">{meta}</span>}
      </div>
      {children}
    </section>
  );
}

function Loading() {
  return (
    <p className="flex items-center gap-2 text-sm text-ink-400">
      <span className="live-dot" aria-hidden /> 불러오는 중
    </p>
  );
}

function LoadError({ what, error, onRetry }: { what: string; error: string; onRetry: () => void }) {
  return (
    <div className="notice notice-bad flex items-center gap-3" role="alert">
      <span className="min-w-0 flex-1 break-words">{what} 불러오지 못했습니다. {error}</span>
      <button type="button" onClick={onRetry} className="btn btn-sm btn-secondary shrink-0">
        다시 시도
      </button>
    </div>
  );
}

function RefreshButton({ onClick, loading }: { onClick: () => void; loading: boolean }) {
  return (
    <button type="button" onClick={onClick} disabled={loading} aria-busy={loading} className="btn btn-sm btn-secondary">
      {/* The dot is the only sign of a reload when data is already on screen. */}
      {loading ? <span className="live-dot" aria-hidden /> : <RefreshCcw strokeWidth={1.5} aria-hidden />}
      새로고침
    </button>
  );
}
