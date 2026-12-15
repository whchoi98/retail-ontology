'use client';

// Metric store: named, parameterised, read-only Cypher definitions. Nothing is
// computed ahead of time. A definition is stored, and this page or the chat
// agent (`metric_search`, then `metric_run`) runs it against the graph when
// asked.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Plus } from 'lucide-react';

import { PageHeader } from '@/components/PageHeader';
import { StoreNotice } from '@/components/StoreNotice';
import { MetricDetail } from '@/components/metrics/MetricDetail';
import { MetricForm } from '@/components/metrics/MetricForm';
import { MetricRunPanel } from '@/components/metrics/MetricRunPanel';
import {
  failureOf, listMetrics,
  type Metric, type StoreBackend,
} from '@/lib/definitions-client';
import { useLatestRequest } from '@/lib/use-latest-request';

type Mode = 'view' | 'edit' | 'new';

function matches(metric: Metric, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [metric.id, metric.name, metric.description, metric.unit, ...metric.keywords]
    .some((text) => (text ?? '').toLowerCase().includes(q));
}

export default function MetricsPage() {
  const [metrics, setMetrics] = useState<Metric[] | null>(null);
  const [store, setStore] = useState<StoreBackend | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('view');
  const [query, setQuery] = useState('');
  const begin = useLatestRequest();
  // What to keep open after a reload; the first definition when it is gone.
  const keep = useRef<string | null>(null);

  const load = useCallback(async () => {
    const isLatest = begin();
    setLoading(true);
    setLoadError(null);
    try {
      const body = await listMetrics();
      if (!isLatest()) return;
      setMetrics(body.metrics);
      setStore(body.store);
      setSelected((body.metrics.find((m) => m.id === keep.current) ?? body.metrics[0])?.id ?? null);
      setMode('view');
    } catch (e) {
      if (isLatest()) setLoadError(failureOf(e).message);
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [begin]);

  useEffect(() => { load(); }, [load]);

  function reload() {
    keep.current = selected;
    load();
  }

  const current = useMemo(
    () => metrics?.find((m) => m.id === selected) ?? null,
    [metrics, selected],
  );
  const shown = useMemo(() => (metrics ?? []).filter((m) => matches(m, query)), [metrics, query]);

  function open(id: string) {
    setSelected(id);
    setMode('view');
  }

  function saved(metric: Metric) {
    setMetrics((list) =>
      [...(list ?? []).filter((m) => m.id !== metric.id), metric].sort((a, b) => a.id.localeCompare(b.id)),
    );
    open(metric.id);
  }

  function deleted(id: string) {
    const rest = (metrics ?? []).filter((m) => m.id !== id);
    setMetrics(rest);
    setSelected(rest[0]?.id ?? null);
    setMode('view');
  }

  const storeName = store === 'postgres' ? 'Aurora PostgreSQL' : store === 'memory' ? '메모리' : '확인 전';

  return (
    <>
      <PageHeader
        title="지표 저장소"
        meta={metrics === null
          ? '이름, 단위, 매개변수, 읽기 전용 Cypher로 이루어진 지표 정의'
          : `지표 정의 ${metrics.length}건, 저장소 ${storeName}, 실행은 Neptune에 읽기 전용 질의`}
      />

      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-5 px-6 py-6">
        <p className="max-w-4xl text-sm leading-6 text-ink-400">
          지표는 값이 아니라 정의로 저장합니다. 실행할 때마다 그래프에 읽기 전용으로 질의하므로 같은 지표는 누가 물어도
          같은 식으로 계산됩니다. 대화형 에이전트는{' '}
          <span className="font-mono text-xs text-ink-100">metric_search</span>로 정의를 찾고{' '}
          <span className="font-mono text-xs text-ink-100">metric_run</span>으로 실행하며, 이름과 설명, 단위,
          매개변수만 받고 Cypher는 받지 않습니다.
        </p>

        <StoreNotice store={store} />

        {loadError && (
          <div role="alert" className="notice notice-bad flex items-center gap-3">
            <span className="min-w-0 flex-1 break-words">지표 목록을 불러오지 못했습니다. {loadError}</span>
            <button type="button" onClick={reload} className="btn btn-sm btn-secondary shrink-0">다시 시도</button>
          </div>
        )}

        {loading && metrics === null && (
          <p className="flex items-center gap-2 text-sm text-ink-500">
            <span className="live-dot" aria-hidden /> 지표 정의를 불러오는 중
          </p>
        )}

        {metrics !== null && (
          <div className="grid items-start gap-5 lg:grid-cols-[20rem_minmax(0,1fr)]">
            <aside className="card p-3" aria-label="지표 목록">
              <div className="flex items-center gap-2">
                <input
                  type="search"
                  aria-label="지표 찾기"
                  className="field field-sm min-w-0 flex-1"
                  placeholder="이름, id, 검색어로 찾기"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm btn-secondary shrink-0"
                  onClick={() => setMode('new')}
                  aria-pressed={mode === 'new'}
                >
                  <Plus strokeWidth={1.5} aria-hidden /> 새 지표
                </button>
              </div>
              <div className="mt-3 px-1 font-mono text-2xs text-ink-500">
                {query.trim() ? `${metrics.length}건 중 ${shown.length}건` : `${metrics.length}건`}
              </div>
              <ul className="mt-1 space-y-0.5">
                {metrics.length === 0 && (
                  <li className="px-2 py-3 text-xs text-ink-500">저장된 지표가 없습니다</li>
                )}
                {metrics.length > 0 && shown.length === 0 && (
                  <li className="px-2 py-3 text-xs text-ink-500">찾는 말에 맞는 지표가 없습니다</li>
                )}
                {shown.map((m) => {
                  const active = mode !== 'new' && m.id === selected;
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        onClick={() => open(m.id)}
                        aria-current={active ? 'true' : undefined}
                        className={`w-full rounded-md px-2 py-2 text-left transition-colors ${active ? 'bg-ink-800' : 'hover:bg-ink-800'}`}
                      >
                        <span className={`block truncate text-sm text-ink-100 ${active ? 'font-medium' : ''}`}>
                          {m.name}
                        </span>
                        <span className="mt-1 flex items-center gap-2">
                          <span className="min-w-0 flex-1"><span className="sku-tag">{m.id}</span></span>
                          {m.unit && <span className="shrink-0 font-mono text-2xs text-ink-500">{m.unit}</span>}
                          {!m.check.ok && <span className="badge badge-warn shrink-0">검사 불일치</span>}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </aside>

            <div className="min-w-0 space-y-5">
              {mode === 'new' && (
                <MetricForm
                  key="new"
                  metric={null}
                  onSaved={saved}
                  onCancel={() => setMode('view')}
                  onReload={reload}
                />
              )}
              {mode === 'edit' && current && (
                <MetricForm
                  key={`${current.id}:${current.version}`}
                  metric={current}
                  onSaved={saved}
                  onCancel={() => setMode('view')}
                  onReload={reload}
                />
              )}
              {mode === 'view' && current && (
                <>
                  <MetricDetail
                    key={current.id}
                    metric={current}
                    onEdit={() => setMode('edit')}
                    onDeleted={deleted}
                  />
                  <MetricRunPanel key={`${current.id}:${current.version}`} metric={current} />
                </>
              )}
              {mode !== 'new' && !current && (
                <p className="notice">
                  {metrics.length === 0
                    ? '저장된 지표가 없습니다. 「새 지표」로 첫 정의를 만드세요'
                    : '왼쪽 목록에서 지표를 고르세요'}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
