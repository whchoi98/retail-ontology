'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Search } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { fmtInt } from '@/lib/format';
import { useLatestRequest } from '@/lib/use-latest-request';

// Cytoscape imports browser-only globals; load client-side only.
const CytoscapeView = dynamic(
  () => import('@/components/graph/CytoscapeView').then((m) => m.CytoscapeView),
  { ssr: false },
);

// The picker and the graph stay in view while the result column scrolls:
// 56px header + 24px padding above and below.
const PICKER_HEIGHT = 'xl:h-[calc(100vh-6.5rem)]';
const GRAPH_HEIGHT = 'min(600px, calc(100vh - 12rem))';

/** How many ingredient ids a row shows before "외 N개". */
const ID_PREVIEW = 6;

function IdList({ ids, limit = ID_PREVIEW }: { ids: string[]; limit?: number }) {
  if (ids.length === 0) return <span className="text-xs text-ink-500">없음</span>;
  return (
    <div className="flex flex-wrap items-center gap-1">
      {ids.slice(0, limit).map((id) => <span key={id} className="sku-tag">{id}</span>)}
      {ids.length > limit && (
        <span className="text-2xs text-ink-500">외 {fmtInt(ids.length - limit)}개</span>
      )}
    </div>
  );
}

export default function PersonaMatchPage() {
  const [personas, setPersonas] = useState<api.PersonaListItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [result, setResult] = useState<api.PersonaMatchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const beginList = useLatestRequest();
  const beginMatch = useLatestRequest();

  const loadPersonas = useCallback(async () => {
    const isLatest = beginList();
    setListError(null);
    try {
      const r = await api.listPersonas(60);
      if (isLatest()) setPersonas(r.items);
    } catch (e) {
      if (isLatest()) setListError(e instanceof Error ? e.message : String(e));
    }
  }, [beginList]);

  useEffect(() => { loadPersonas(); }, [loadPersonas]);

  async function match(personaId: string) {
    // Picking another persona while one is loading: only the newest answer lands.
    const isLatest = beginMatch();
    setSelectedId(personaId);
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.personaMatch(personaId, 10);
      if (isLatest()) setResult(r);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }

  const filtered = useMemo(() => {
    if (!personas) return [];
    const f = filter.trim().toLowerCase();
    if (!f) return personas;
    return personas.filter((p) =>
      String(p.label_ko ?? '').toLowerCase().includes(f)
      || String(p.life_stage_ko ?? '').toLowerCase().includes(f)
      || String(p.narrative_ko ?? '').toLowerCase().includes(f),
    );
  }, [personas, filter]);

  // The persona is the anchor of the graph; its node id is the graph's own.
  const anchorIds = useMemo(() => {
    const node = result?.subgraph.nodes.find((n) => n.data.label === 'Persona');
    return node ? [node.data.id] : [];
  }, [result]);

  return (
    <>
      <PageHeader
        code="D"
        title="페르소나 매칭"
        meta="Neptune openCypher, 관심사 일치와 선호 성분은 가점, 회피 성분 포함은 위반"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 grid gap-6 xl:grid-cols-[320px_minmax(0,1fr)_minmax(0,420px)]">
        <aside className={`card flex max-h-96 flex-col overflow-hidden xl:sticky xl:top-20 xl:max-h-none xl:self-start ${PICKER_HEIGHT}`}>
          <div className="border-b border-ink-700 p-4">
            <div className="flex items-baseline gap-2">
              <h2 className="label">페르소나</h2>
              {personas && (
                <span className="font-mono text-2xs text-ink-500">{fmtInt(personas.length)}명</span>
              )}
            </div>
            <p className="mt-1 text-2xs leading-4 text-ink-500">기준 페르소나가 먼저, 그다음은 관심사가 많은 순</p>
            <div className="relative mt-3">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
                strokeWidth={1.5}
                aria-hidden
              />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="이름, 생애 단계로 찾기"
                aria-label="페르소나 찾기"
                className="field field-sm w-full pl-8"
              />
            </div>
          </div>

          {listError ? (
            <div className="p-4">
              <div className="notice notice-bad flex flex-col gap-2" role="alert">
                <span className="break-words">페르소나 목록을 불러오지 못했습니다. {listError}</span>
                <button type="button" onClick={loadPersonas} className="btn btn-sm btn-secondary self-start">
                  다시 시도
                </button>
              </div>
            </div>
          ) : !personas ? (
            <p className="flex items-center gap-2 p-4 text-xs text-ink-500">
              <span className="live-dot" aria-hidden /> 불러오는 중
            </p>
          ) : filtered.length === 0 ? (
            <p className="p-4 text-xs text-ink-500">찾는 페르소나가 없습니다</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto py-1">
              {filtered.map((p) => {
                const meta = [
                  p.age ? `${p.age}세` : null,
                  p.life_stage_ko || null,
                  `관심사 ${fmtInt(p.concern_count)}개`,
                ].filter(Boolean).join(', ');
                return (
                  <li key={p.persona_id}>
                    <button
                      type="button"
                      onClick={() => match(p.persona_id)}
                      aria-pressed={p.persona_id === selectedId}
                      className="block w-full px-4 py-2 text-left transition-colors hover:bg-ink-800 aria-pressed:bg-ink-800"
                    >
                      <span className="flex items-center gap-2">
                        <span className="min-w-0 truncate text-sm text-ink-100">{p.label_ko}</span>
                        {p.is_spine && <span className="tag shrink-0">기준</span>}
                        {p.is_wow && <span className="tag shrink-0">대표</span>}
                      </span>
                      <span className="mt-1 block truncate text-2xs text-ink-500">{meta}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className="flex min-w-0 flex-col gap-5">
          {error && (
            <div className="notice notice-bad flex items-center gap-3" role="alert">
              <span className="min-w-0 flex-1 break-words">매칭하지 못했습니다. {error}</span>
              {selectedId && (
                <button type="button" onClick={() => match(selectedId)} className="btn btn-sm btn-secondary shrink-0">
                  다시 시도
                </button>
              )}
            </div>
          )}

          {loading && (
            <p className="flex items-center gap-2 text-xs text-ink-400">
              <span className="live-dot" aria-hidden /> 매칭 중
            </p>
          )}

          {!result && !loading && !error && (
            <p className="notice">
              왼쪽에서 페르소나를 고르면 추천 제품과 회피 성분이 든 제품이 표시됩니다
            </p>
          )}

          {result && (
            <>
              <article className="card p-5">
                <div className="label">선택한 페르소나</div>
                <h2 className="mt-1 text-base font-medium text-ink-100">{String(result.persona.label_ko ?? '')}</h2>
                {result.persona.narrative_ko && (
                  <p className="mt-2 text-sm leading-6 text-ink-300">{String(result.persona.narrative_ko)}</p>
                )}
                {result.concerns.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1">
                    {result.concerns.map((c, i) => (
                      <span key={String(c.concern_id ?? i)} className="badge">
                        {String(c.name_ko ?? c.concern_id)}
                      </span>
                    ))}
                  </div>
                )}
                <dl className="mt-4 grid gap-4 border-t border-ink-700 pt-4 sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="mb-2 text-xs text-ink-500">
                      선호 성분 {fmtInt(result.preferred_ingredients.length)}개
                    </dt>
                    <dd><IdList ids={result.preferred_ingredients} /></dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="mb-2 text-xs text-ink-500">
                      회피 성분 {fmtInt(result.avoided_ingredients.length)}개
                    </dt>
                    <dd><IdList ids={result.avoided_ingredients} /></dd>
                  </div>
                </dl>
              </article>

              <section>
                <div className="mb-3 flex items-baseline gap-2">
                  <h3 className="label">추천 제품</h3>
                  <span className="font-mono text-2xs text-ink-500">
                    {fmtInt(result.recommendations.length)}건, 점수 높은 순
                  </span>
                </div>
                {result.recommendations.length === 0 ? (
                  <p className="notice">회피 성분 없이 이 페르소나의 관심사에 맞는 제품이 없습니다</p>
                ) : (
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {result.recommendations.map((p) => (
                      <li key={p.sku_id} className="card p-4">
                        <div className="mb-2 flex items-center gap-3">
                          <span className="sku-tag">{p.sku_id}</span>
                          <span className="ml-auto font-mono text-2xs text-ink-400 tabular-nums">
                            점수 {fmtInt(p.score)}
                          </span>
                        </div>
                        <p className="text-sm leading-5 text-ink-100 line-clamp-2">{p.name}</p>
                        <p className="mt-2 text-2xs text-ink-500 tabular-nums">
                          관심사 일치 {fmtInt(p.concern_match)}개, 선호 성분 {fmtInt(p.prefer_score)}개
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {result.warnings.length > 0 && (
                <section>
                  <div className="mb-3 flex items-baseline gap-2">
                    <h3 className="label">회피 성분이 든 제품</h3>
                    <span className="font-mono text-2xs text-ink-500">{fmtInt(result.warnings.length)}건</span>
                  </div>
                  <ul className="grid gap-2 sm:grid-cols-2">
                    {result.warnings.map((p) => (
                      <li key={p.sku_id} className="card p-4">
                        <div className="mb-2 flex items-center gap-3">
                          <span className="sku-tag">{p.sku_id}</span>
                          <span className="badge badge-bad ml-auto">위반 {fmtInt(p.violation_count)}건</span>
                        </div>
                        <p className="text-sm leading-5 text-ink-100 line-clamp-2">{p.name}</p>
                        <div className="mt-2">
                          <IdList ids={p.violations} limit={5} />
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </section>

        <aside className="min-w-0 xl:sticky xl:top-20 xl:self-start">
          {/* No heading before a result: the two empty-state notes then start on one line. */}
          {result && (
            <div className="mb-3 flex items-baseline gap-2">
              <h2 className="label">연결 그래프</h2>
              <span className="font-mono text-2xs text-ink-500">
                노드 {fmtInt(result.subgraph.nodes.length)}개, 관계 {fmtInt(result.subgraph.edges.length)}개
              </span>
            </div>
          )}
          {result && result.subgraph.nodes.length > 0 ? (
            <CytoscapeView graph={result.subgraph} anchorIds={anchorIds} height={GRAPH_HEIGHT} />
          ) : (
            <p className="notice">
              {result ? '이 결과에는 그래프가 없습니다' : '페르소나와 관심사, 후보 제품이 여기에 그려집니다'}
            </p>
          )}
        </aside>
      </div>
    </>
  );
}
