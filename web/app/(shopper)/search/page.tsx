'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Search } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { SEARCH_QUERY_MAX } from '@/lib/input-limits';

// Cytoscape imports browser-only globals; load client-side only.
const CytoscapeView = dynamic(
  () => import('@/components/graph/CytoscapeView').then((m) => m.CytoscapeView),
  { ssr: false },
);

const SAMPLES = [
  '여름철 민감성 피부에 좋은 선크림 추천해줘',
  '글루텐프리 4세 아이 간식, 100칼로리 이하',
  '임산부도 사용 가능한 비건 화장품',
  '20대 여드름성 피부 토너',
  '캠핑갈 때 필요한 간편식',
];

// Names for the phases /api/search/stream emits. `rerank` arrives only when
// the reranker actually ordered the hits; an unknown phase shows its own name.
const PHASE_LABEL: Record<string, string> = {
  bm25: 'Nori BM25',
  knn: 'Cohere embed-v4 KNN',
  rrf: 'RRF 융합',
  rerank: '재순위화',
};

const RANKED_BY: Record<api.SearchResponse['ranked_by'], string> = {
  rrf: 'RRF 융합 순위',
  rerank: '재순위화 순위',
};

// What the result graph draws next to the top hits: the classes that say why
// a product matched or where it is sold. A product also links to its reviews,
// stock rows, shipments and transactions, which would bury that answer.
const GRAPH_CLASSES = new Set(['Brand', 'Category', 'Ingredient', 'Nutrient', 'Concern', 'Trend', 'Channel']);

/** The top hits and their direct neighbours of `GRAPH_CLASSES`. Canvas node
 *  ids are Neptune ids, not SKU ids, so the hits are found by `sku_id`. If
 *  none is found the subgraph is drawn as it came. */
function resultGraph(subgraph: api.Subgraph | undefined, topSkus: string[]): { graph: api.Subgraph; anchorIds: string[] } {
  const nodes = subgraph?.nodes ?? [];
  const edges = subgraph?.edges ?? [];
  const wanted = new Set(topSkus);
  const anchorIds = nodes
    .filter((n) => n.data.label === 'Product' && wanted.has(String(n.data.sku_id ?? '')))
    .map((n) => n.data.id);
  if (anchorIds.length === 0) return { graph: { nodes, edges }, anchorIds };

  const anchors = new Set(anchorIds);
  const labelOf = new Map(nodes.map((n) => [n.data.id, String(n.data.label ?? '')]));
  const keep = new Set(anchorIds);
  const kept = edges.filter((e) => {
    const { source, target } = e.data;
    const other = anchors.has(source) ? target : anchors.has(target) ? source : null;
    if (other === null || anchors.has(other) || !GRAPH_CLASSES.has(labelOf.get(other) ?? '')) return false;
    keep.add(other);
    return true;
  });
  return { graph: { nodes: nodes.filter((n) => keep.has(n.data.id)), edges: kept }, anchorIds };
}

// The graph stays in view while the result list scrolls.
const GRAPH_HEIGHT = 'min(600px, calc(100vh - 12rem))';

export default function SearchPage() {
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<api.SearchResponse | null>(null);
  const [phases, setPhases] = useState<api.SearchPhase[]>([]);
  // The query the current result or error belongs to — the retry target.
  const [lastQuery, setLastQuery] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  async function runSearch(raw: string) {
    const query = raw.trim();
    if (!query) return;
    // A newer search replaces the one in flight: its stream is cancelled and
    // its late events can no longer overwrite this one's.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setQ(query);
    setLastQuery(query);
    setLoading(true);
    setError(null);
    setResult(null);
    setPhases([]);
    try {
      await api.searchStream(
        { q: query, topK: 10 },
        (event) => {
          if (controller.signal.aborted) return;
          if (event.type === 'phase') {
            // The API reports a search failure as a phase, followed by an empty result.
            if (event.data.name === 'error') setError(event.data.detail ?? '검색에 실패했습니다');
            else setPhases((p) => [...p, event.data]);
          } else if (event.type === 'result') {
            setResult(event.data);
          }
        },
        controller.signal,
      );
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e instanceof Error ? e.message : '검색에 실패했습니다');
    } finally {
      if (abortRef.current === controller) setLoading(false);
    }
  }

  const hits = result?.hits ?? [];
  const { graph, anchorIds } = useMemo(
    () => resultGraph(result?.subgraph, (result?.hits ?? []).slice(0, 5).map((h) => h.sku_id)),
    [result],
  );

  return (
    <>
      <PageHeader
        code="A"
        title="의미 검색"
        meta="한국어 문장 검색, Nori BM25 + Cohere embed-v4 KNN, RRF 융합, Neptune 그래프"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <form
          onSubmit={(e) => { e.preventDefault(); runSearch(q); }}
          className="flex gap-2"
        >
          <div className="relative flex-1">
            <Search
              size={16}
              strokeWidth={1.5}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-500"
              aria-hidden
            />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              maxLength={SEARCH_QUERY_MAX}
              placeholder="찾는 상품을 문장으로 입력"
              aria-label="검색어"
              className="field pl-9"
            />
          </div>
          <button type="submit" disabled={!q.trim()} className="btn btn-primary">
            검색
          </button>
        </form>

        <div className="flex flex-wrap gap-2">
          {SAMPLES.map((s) => (
            <button key={s} type="button" onClick={() => runSearch(s)} className="chip chip-inline">
              {s}
            </button>
          ))}
        </div>

        {(loading || phases.length > 0) && (
          <ol className="flex flex-wrap items-center gap-2" aria-label="검색 단계">
            {phases.map((p, i) => (
              <li key={i} className="tag">
                {PHASE_LABEL[p.name] ?? p.name}
                {typeof p.ms === 'number' && <span className="text-ink-500">{p.ms}ms</span>}
              </li>
            ))}
            {loading && (
              <li className="flex items-center gap-2 text-xs text-ink-400">
                <span className="live-dot" aria-hidden />
                검색 중
              </li>
            )}
          </ol>
        )}

        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">검색하지 못했습니다. {error}</span>
            <button type="button" onClick={() => runSearch(lastQuery)} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        {!result && !loading && !error && (
          <p className="notice">
            문장으로 검색하면 맞는 상품 목록과, 상위 5개 상품이 어떤 브랜드, 성분, 관심사와 연결되는지 보여 주는 그래프를 표시합니다.
          </p>
        )}

        {result && !error && hits.length === 0 && (
          <p className="notice">
            「{result.query_echo}」에 맞는 상품을 찾지 못했습니다. 다른 표현으로 검색해 보세요.
          </p>
        )}

        {result && hits.length > 0 && (
          <div className="grid gap-6 xl:grid-cols-2">
            <section className="min-w-0">
              <div className="mb-3 flex items-baseline gap-2">
                <h2 className="label">결과</h2>
                <span className="font-mono text-2xs text-ink-500">
                  {hits.length}건, {RANKED_BY[result.ranked_by] ?? RANKED_BY.rrf}
                </span>
              </div>
              <ol className="flex flex-col gap-2">
                {hits.map((h, i) => (
                  <li key={`${h.sku_id}-${i}`} className="card p-4">
                    <div className="mb-2 flex items-center gap-3">
                      <span className="w-4 font-mono text-2xs text-ink-500 tabular-nums">{i + 1}</span>
                      <span className="sku-tag">{h.sku_id}</span>
                      <span className="ml-auto font-mono text-2xs text-ink-400 tabular-nums">
                        {h.score.toFixed(3)}
                      </span>
                    </div>
                    <p className="pl-7 text-sm leading-6 text-ink-200 line-clamp-3">{h.text}</p>
                  </li>
                ))}
              </ol>
            </section>

            <section className="min-w-0 xl:sticky xl:top-20 xl:self-start">
              <div className="mb-3 flex items-baseline gap-2">
                <h2 className="label">연결 그래프</h2>
                <span className="font-mono text-2xs text-ink-500">
                  상위 5개 상품과 직접 연결된 브랜드, 카테고리, 성분, 관심사, 채널. 노드 {graph.nodes.length}개, 관계 {graph.edges.length}개
                </span>
              </div>
              {graph.nodes.length > 0 ? (
                <CytoscapeView
                  graph={graph}
                  anchorIds={anchorIds}
                  height={GRAPH_HEIGHT}
                />
              ) : (
                <p className="notice">이 결과의 그래프를 불러오지 못했습니다.</p>
              )}
            </section>
          </div>
        )}
      </div>
    </>
  );
}
