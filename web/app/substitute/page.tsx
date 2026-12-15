'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Search } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { fmtInt, fmtPercentValue, fmtWon } from '@/lib/format';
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

const DOMAIN_LABEL: Record<string, string> = { beauty: '화장품', grocery: '식품' };

/** Shared ingredient ids shown per candidate before "외 N개". */
const SHARED_PREVIEW = 5;

/** A price change against the original, with its sign: +12.3% / -5.0%. */
function fmtDelta(pct: number): string {
  return `${pct > 0 ? '+' : ''}${fmtPercentValue(pct)}`;
}

export default function SubstitutePage() {
  const [samples, setSamples] = useState<api.SubstituteSampleProduct[] | null>(null);
  const [samplesError, setSamplesError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [sameBrandOk, setSameBrandOk] = useState(false);
  const [result, setResult] = useState<api.SubstituteResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const beginSamples = useLatestRequest();
  const beginLookup = useLatestRequest();

  const loadSamples = useCallback(async () => {
    const isLatest = beginSamples();
    setSamplesError(null);
    try {
      const r = await api.substituteSamples(15);
      if (isLatest()) setSamples(r.items);
    } catch (e) {
      if (isLatest()) setSamplesError(e instanceof Error ? e.message : String(e));
    }
  }, [beginSamples]);

  useEffect(() => { loadSamples(); }, [loadSamples]);

  async function lookup(skuId: string, brandOk = sameBrandOk) {
    // Picking another product or flipping the brand option while one lookup
    // runs: only the newest answer lands.
    const isLatest = beginLookup();
    setSelected(skuId);
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.substitute(skuId, brandOk, 8);
      if (isLatest()) setResult(r);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }

  function toggleSameBrand(next: boolean) {
    setSameBrandOk(next);
    if (selected) lookup(selected, next);
  }

  const filtered = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return samples ?? [];
    return (samples ?? []).filter((p) =>
      String(p.name ?? '').toLowerCase().includes(f) || String(p.sku_id ?? '').toLowerCase().includes(f),
    );
  }, [samples, filter]);

  // The original product is the anchor of the graph; its node id is the graph's own.
  const anchorIds = useMemo(() => {
    const sku = result?.original.sku_id;
    const node = result?.subgraph.nodes.find((n) => n.data.label === 'Product' && n.data.sku_id === sku);
    return node ? [node.data.id] : [];
  }, [result]);

  const categoryName = result
    ? String(result.category.retail_category_ko ?? result.category.gs1_brick_name_en ?? '')
    : '';

  return (
    <>
      <PageHeader
        code="F"
        title="대체재 추천"
        meta="같은 GS1 카테고리 안에서 공통 성분, 공통 관심사, 가격 근접도로 점수화"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 grid gap-6 xl:grid-cols-[320px_minmax(0,1fr)_minmax(0,420px)]">
        <aside className={`card flex max-h-96 flex-col overflow-hidden xl:sticky xl:top-20 xl:max-h-none xl:self-start ${PICKER_HEIGHT}`}>
          <div className="border-b border-ink-700 p-4">
            <div className="flex items-baseline gap-2">
              <h2 className="label">원본 제품</h2>
              {samples && <span className="font-mono text-2xs text-ink-500">{fmtInt(samples.length)}개</span>}
            </div>
            <p className="mt-1 text-2xs leading-4 text-ink-500">성분과 관심사 연결이 많은 제품부터</p>
            <div className="relative mt-3">
              <Search
                className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
                strokeWidth={1.5}
                aria-hidden
              />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="제품명, SKU로 찾기"
                aria-label="원본 제품 찾기"
                className="field field-sm w-full pl-8"
              />
            </div>
            <label className="mt-3 flex cursor-pointer items-center gap-2 text-xs text-ink-300">
              <input
                type="checkbox"
                checked={sameBrandOk}
                onChange={(e) => toggleSameBrand(e.target.checked)}
                className="h-4 w-4 accent-accent-400"
              />
              같은 브랜드 제품도 후보에 포함
            </label>
          </div>

          {samplesError ? (
            <div className="p-4">
              <div className="notice notice-bad flex flex-col gap-2" role="alert">
                <span className="break-words">제품 목록을 불러오지 못했습니다. {samplesError}</span>
                <button type="button" onClick={loadSamples} className="btn btn-sm btn-secondary self-start">
                  다시 시도
                </button>
              </div>
            </div>
          ) : !samples ? (
            <p className="flex items-center gap-2 p-4 text-xs text-ink-500">
              <span className="live-dot" aria-hidden /> 불러오는 중
            </p>
          ) : filtered.length === 0 ? (
            <p className="p-4 text-xs text-ink-500">찾는 제품이 없습니다</p>
          ) : (
            <ul className="min-h-0 flex-1 overflow-y-auto py-1">
              {filtered.map((p) => (
                <li key={p.sku_id}>
                  <button
                    type="button"
                    onClick={() => lookup(p.sku_id)}
                    aria-pressed={p.sku_id === selected}
                    className="block w-full px-4 py-2 text-left transition-colors hover:bg-ink-800 aria-pressed:bg-ink-800"
                  >
                    <span className="block truncate text-sm text-ink-100">{p.name}</span>
                    <span className="mt-1 flex items-center gap-2 text-2xs text-ink-500">
                      <span className="sku-tag">{p.sku_id}</span>
                      {p.domain && <span>{DOMAIN_LABEL[p.domain] ?? p.domain}</span>}
                      {p.price_krw ? (
                        <span className="ml-auto font-mono tabular-nums">{fmtWon(p.price_krw)}</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="flex min-w-0 flex-col gap-5">
          {error && (
            <div className="notice notice-bad flex items-center gap-3" role="alert">
              <span className="min-w-0 flex-1 break-words">대체재를 찾지 못했습니다. {error}</span>
              {selected && (
                <button type="button" onClick={() => lookup(selected)} className="btn btn-sm btn-secondary shrink-0">
                  다시 시도
                </button>
              )}
            </div>
          )}

          {loading && (
            <p className="flex items-center gap-2 text-xs text-ink-400">
              <span className="live-dot" aria-hidden /> 후보를 찾는 중
            </p>
          )}

          {!result && !loading && !error && (
            <p className="notice">왼쪽에서 원본 제품을 고르면 같은 카테고리의 대체재 후보가 점수순으로 표시됩니다</p>
          )}

          {result && (
            <>
              <article className="card p-5">
                <div className="label">원본 제품</div>
                <h2 className="mt-1 text-base font-medium text-ink-100">{String(result.original.name_ko ?? '')}</h2>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-ink-400">
                  {result.original.sku_id && <span className="sku-tag">{String(result.original.sku_id)}</span>}
                  {result.original.brand_id && <span className="sku-tag">{String(result.original.brand_id)}</span>}
                  {categoryName && <span>{categoryName}</span>}
                  {result.category.gs1_brick_code && (
                    <span className="sku-tag" title="GS1 GPC 브릭 코드">{String(result.category.gs1_brick_code)}</span>
                  )}
                  {result.original.price_krw ? (
                    <span className="ml-auto font-mono text-ink-200 tabular-nums">
                      {fmtWon(Number(result.original.price_krw))}
                    </span>
                  ) : null}
                </div>
              </article>

              <section>
                <div className="mb-1 flex items-baseline gap-2">
                  <h3 className="label">대체재 후보</h3>
                  <span className="font-mono text-2xs text-ink-500">
                    {fmtInt(result.candidates.length)}건, 점수 높은 순
                  </span>
                </div>
                <p className="mb-3 text-2xs leading-4 text-ink-500">
                  공통 성분 1개에 3점, 공통 관심사 1개에 5점, 가격 차이가 10% 이내면 4점, 25% 이내면 2점
                </p>
                {result.candidates.length === 0 ? (
                  <p className="notice">같은 카테고리에 성분이나 관심사가 겹치는 제품이 없습니다</p>
                ) : (
                  <ol className="flex flex-col gap-2">
                    {result.candidates.map((c) => (
                      <li key={c.sku_id} className="card p-4">
                        <div className="mb-2 flex items-center gap-2">
                          <span className="sku-tag">{c.sku_id}</span>
                          {c.brand_id && <span className="sku-tag">{c.brand_id}</span>}
                          <span className="ml-auto font-mono text-2xs text-ink-400 tabular-nums">
                            점수 {fmtInt(c.score)}
                          </span>
                        </div>
                        <p className="text-sm leading-5 text-ink-100 line-clamp-2">{c.name}</p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          {c.price_krw != null && (
                            <span className="font-mono text-xs text-ink-200 tabular-nums">
                              {fmtWon(c.price_krw)}
                              {c.price_delta_pct != null && (
                                <span className="ml-2 text-ink-500">원본 대비 {fmtDelta(c.price_delta_pct)}</span>
                              )}
                            </span>
                          )}
                          {c.shared_ingredients.length > 0 && (
                            <span className="tag">공통 성분 {fmtInt(c.shared_ingredients.length)}개</span>
                          )}
                          {c.shared_concerns.length > 0 && (
                            <span className="tag">공통 관심사 {fmtInt(c.shared_concerns.length)}개</span>
                          )}
                        </div>
                        {c.shared_ingredients.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-1">
                            {c.shared_ingredients.slice(0, SHARED_PREVIEW).map((id) => (
                              <span key={id} className="sku-tag">{id}</span>
                            ))}
                            {c.shared_ingredients.length > SHARED_PREVIEW && (
                              <span className="text-2xs text-ink-500">
                                외 {fmtInt(c.shared_ingredients.length - SHARED_PREVIEW)}개
                              </span>
                            )}
                          </div>
                        )}
                      </li>
                    ))}
                  </ol>
                )}
              </section>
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
              {result ? '이 결과에는 그래프가 없습니다' : '원본 제품과 카테고리, 후보 제품이 여기에 그려집니다'}
            </p>
          )}
        </aside>
      </div>
    </>
  );
}
