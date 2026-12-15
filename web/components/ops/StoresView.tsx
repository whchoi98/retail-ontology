'use client';

// 「데이터 저장소」: what the three stores hold right now (GET /api/ops/stores).
// The graph, the search index and the document store are read on their own,
// and so is each further read of the index (kinds, vector field, samples).
// What was not read shows its reason; nothing stands in for it, so a count
// that is on the page is a count the store returned.

import { useEffect } from 'react';
import Link from 'next/link';

import { DomainGlyph } from '@/components/graph/DomainGlyph';
import { KpiStrip } from '@/components/KpiStrip';
import { fmtInt } from '@/lib/format';
import { classMeta, domainOf } from '@/lib/ontology-meta';
import {
  opsStores,
  type DocumentContents,
  type GraphContents,
  type SearchContents,
  type StoreBackend,
  type StoreContents,
} from '@/lib/ops-client';

import {
  Facts, LoadError, Loading, Mono, Panel, ReadBar, ReasonNotice, Section,
  fmtLocal, reasonText, sharePct, useLoader,
} from './OpsParts';

// How the loader names a document of the index, and a definition of the store.
const INDEX_KIND: Record<string, string> = { product: '상품', review: '리뷰', other: '종류 없음' };
const DEFINITION_KIND: Record<string, string> = { cq: '역량 질문', metric: '지표' };
const CQ_STATUS: Record<string, string> = { draft: '초안', review: '검토 중', approved: '승인', retired: '폐기' };
const BACKEND: Record<StoreBackend, string> = { postgres: 'Aurora PostgreSQL', memory: 'API 태스크 메모리' };

// Pages that read each store.
const READ_BY: Record<'graph' | 'search' | 'documents', { href: string; label: string }[]> = {
  graph: [
    { href: '/objects/product', label: '객체 탐색기' },
    { href: '/rules', label: '온톨로지 규칙' },
    { href: '/ops/ingest', label: '데이터 적재' },
  ],
  documents: [
    { href: '/cq', label: '역량 질문' },
    { href: '/metrics', label: '지표 저장소' },
  ],
  search: [
    { href: '/search', label: '의미 검색' },
    { href: '/chat', label: '대화형 에이전트' },
  ],
};

export function StoresView() {
  const { data, loading, error, load } = useLoader(opsStores);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <ReadBar onRefresh={load} loading={loading} checkedAt={data?.checked_at} ttl={data?.cache_ttl_s} />

      {error && <LoadError what="데이터 저장소를" error={error} onRetry={load} />}
      {!data && loading && <Loading />}

      {data && (
        <>
          <Summary data={data} />
          <GraphSection graph={data.graph} />
          <SearchSection search={data.search} />
          <DocumentSection documents={data.documents} />
        </>
      )}
    </>
  );
}

function Summary({ data }: { data: StoreContents }) {
  const { graph, search, documents } = data;
  return (
    <KpiStrip kpis={[
      { label: '그래프 노드', value: fmtInt(graph.nodes), delta: reasonText(graph.error) },
      { label: '그래프 엣지', value: fmtInt(graph.edges), delta: reasonText(graph.error) },
      { label: '검색 인덱스 문서', value: fmtInt(search.documents), delta: reasonText(search.error) ?? search.index ?? undefined },
      {
        label: '저장된 정의',
        value: fmtInt(documents.total),
        delta: reasonText(documents.error) ?? (documents.store ? BACKEND[documents.store] : undefined),
      },
    ]} />
  );
}

function ReadBy({ pages }: { pages: { href: string; label: string }[] }) {
  return (
    <p className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-500">
      이 저장소를 읽는 화면
      {pages.map((p) => (
        <Link key={p.href} href={p.href} className="text-accent-400 hover:text-accent-200">{p.label}</Link>
      ))}
    </p>
  );
}

// ─── Graph ──────────────────────────────────────────────────────────────────

function GraphSection({ graph }: { graph: GraphContents }) {
  const held = graph.classes.filter((c) => c.count > 0).length;
  return (
    <Section
      title="그래프"
      meta={graph.error ? 'Neptune' : `Neptune, 클래스 ${graph.classes.length}개 중 ${held}개에 노드가 있습니다`}
    >
      <ReadBy pages={READ_BY.graph} />
      {graph.error ? (
        <ReasonNotice what="그래프를" reason={graph.error} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-2">
          <Panel title="클래스별 노드" sub={`합계 ${fmtInt(graph.nodes)}개`}>
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>클래스</th>
                    <th className="num">노드 수</th>
                    <th className="w-24">비중</th>
                    <th>예시 키</th>
                  </tr>
                </thead>
                <tbody>
                  {graph.classes.map((c) => {
                    const slug = classMeta(c.label)?.slug;
                    const name = (
                      <span className="flex min-w-0 items-center gap-2">
                        <DomainGlyph domain={domainOf(c.label)} size={10} />
                        <span className="truncate">{c.ko ?? c.label}</span>
                        {c.ko && <span className="font-mono text-2xs text-ink-500">{c.label}</span>}
                      </span>
                    );
                    return (
                      <tr key={c.label}>
                        <td>
                          <span className="flex items-center gap-2">
                            {slug
                              ? <Link href={`/objects/${slug}`} className="min-w-0 hover:text-accent-200">{name}</Link>
                              : name}
                            {/* A label the loader wrote that the registry does not declare. */}
                            {c.ko == null && <span className="badge badge-warn">레지스트리에 없음</span>}
                            {c.entry && <span className="tag">탐색 시작점</span>}
                          </span>
                        </td>
                        <td className={`num ${c.count === 0 ? 'text-ink-500' : ''}`}>{fmtInt(c.count)}</td>
                        <td>
                          <div className="meter" aria-hidden><span style={{ width: `${sharePct(c.count, graph.nodes)}%` }} /></div>
                        </td>
                        <td>{c.sample_id ? <span className="sku-tag" title={c.sample_id}>{c.sample_id}</span> : <span className="text-ink-500">-</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="관계 유형별 엣지" sub={`합계 ${fmtInt(graph.edges)}개`}>
            <div className="overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>관계</th>
                    <th>출발 클래스</th>
                    <th>도착 클래스</th>
                    <th className="num">엣지 수</th>
                  </tr>
                </thead>
                <tbody>
                  {graph.relationships.map((r) => {
                    const declared = r.sources.length > 0 || r.targets.length > 0;
                    return (
                      <tr key={r.rel}>
                        <td><Mono>{r.rel}</Mono></td>
                        {declared ? (
                          <>
                            <td className="text-ink-400">{r.sources.join(', ')}</td>
                            <td className="text-ink-400">{r.targets.join(', ')}</td>
                          </>
                        ) : (
                          <td colSpan={2}><span className="badge badge-warn">레지스트리에 없음</span></td>
                        )}
                        <td className={`num ${r.count === 0 ? 'text-ink-500' : ''}`}>{fmtInt(r.count)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </div>
      )}
    </Section>
  );
}

// ─── Search index ───────────────────────────────────────────────────────────

function SearchSection({ search }: { search: SearchContents }) {
  const partial = search.kinds_counted != null && search.documents != null && search.kinds_counted < search.documents;
  return (
    <Section title="검색 인덱스" meta={search.index ? `OpenSearch Serverless, ${search.index}` : 'OpenSearch Serverless'}>
      <ReadBy pages={READ_BY.search} />
      {search.error ? (
        <ReasonNotice what="검색 인덱스를" reason={search.error} />
      ) : (
        <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
          <Panel title="문서 종류" sub={search.kinds_counted != null ? `${fmtInt(search.kinds_counted)}건을 세었습니다` : undefined}>
            {search.kinds_error ? (
              <div className="p-3"><ReasonNotice what="문서 종류를" reason={search.kinds_error} /></div>
            ) : search.kinds.length === 0 ? (
              <p className="p-3 text-xs text-ink-400">인덱스에 문서가 없습니다</p>
            ) : (
              <>
                <ul className="flex flex-col gap-3 px-3 py-3">
                  {search.kinds.map((k) => (
                    <li key={k.kind}>
                      <div className="flex items-baseline gap-2 text-xs">
                        <span className="text-ink-100">{INDEX_KIND[k.kind] ?? k.kind}</span>
                        <span className="font-mono text-2xs text-ink-500">{k.kind}</span>
                        <span className="ml-auto font-mono text-ink-100">{fmtInt(k.count)}</span>
                      </div>
                      <div className="meter mt-1" aria-hidden>
                        <span style={{ width: `${sharePct(k.count, search.kinds_counted)}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
                {partial && (
                  <p className="border-t border-ink-700 px-3 py-2 text-2xs text-ink-500">
                    전체 {fmtInt(search.documents)}건 중 {fmtInt(search.kinds_counted)}건만 대상으로 센 값입니다
                  </p>
                )}
              </>
            )}
          </Panel>

          <Panel title="벡터 필드" sub={search.vector?.field}>
            {search.vector_error ? (
              <div className="p-3"><ReasonNotice what="인덱스 매핑을" reason={search.vector_error} /></div>
            ) : search.vector ? (
              <Facts rows={[
                { label: '차원', value: fmtInt(search.vector.dimension) },
                { label: '색인 방식', value: search.vector.method ? <Mono>{search.vector.method}</Mono> : '-' },
                { label: '거리 함수', value: search.vector.space_type ? <Mono>{search.vector.space_type}</Mono> : '-' },
                { label: '엔진', value: search.vector.engine ? <Mono>{search.vector.engine}</Mono> : '-' },
              ]} />
            ) : (
              <p className="p-3 text-xs text-ink-400">-</p>
            )}
          </Panel>

          <div className="lg:col-span-2">
            <Panel title="예시 문서" sub={search.samples.length > 0 ? `${search.samples.length}건, 본문은 앞부분만 표시합니다` : undefined}>
              {search.samples_error ? (
                <div className="p-3"><ReasonNotice what="예시 문서를" reason={search.samples_error} /></div>
              ) : search.samples.length === 0 ? (
                <p className="p-3 text-xs text-ink-400">인덱스에 문서가 없습니다</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>ID</th>
                        <th>종류</th>
                        <th>본문</th>
                      </tr>
                    </thead>
                    <tbody>
                      {search.samples.map((s, i) => (
                        <tr key={`${s.id ?? 'doc'}-${i}`}>
                          <td className="whitespace-nowrap">
                            {s.id ? <span className="sku-tag" title={s.id}>{s.id}</span> : <span className="text-ink-500">-</span>}
                          </td>
                          <td>{s.kind ? <span className="tag">{INDEX_KIND[s.kind] ?? s.kind}</span> : '-'}</td>
                          <td className="text-ink-400">{s.name ? `${s.name} ` : ''}{s.text ?? '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}
    </Section>
  );
}

// ─── Document store ─────────────────────────────────────────────────────────

function DocumentSection({ documents }: { documents: DocumentContents }) {
  const statuses = Object.entries(documents.cq_status);
  return (
    <Section title="문서 저장소" meta={documents.store ? BACKEND[documents.store] : undefined}>
      <ReadBy pages={READ_BY.documents} />
      {documents.error ? (
        <ReasonNotice what="문서 저장소를" reason={documents.error} />
      ) : (
        <div className="flex flex-col gap-3">
          {documents.store === 'memory' && (
            <p className="notice notice-warn" role="status">
              데이터베이스에 연결되지 않아 정의를 API 태스크 메모리에 보관하고 있습니다. 저장한 정의는 태스크가 다시 시작되면 사라지고 다른 태스크와 공유되지 않습니다.
            </p>
          )}
          <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
            <Panel title="정의 종류" sub={`합계 ${fmtInt(documents.total)}개`}>
              <Facts rows={documents.kinds.map((k) => ({
                label: DEFINITION_KIND[k.kind] ?? k.kind,
                value: <span className="font-mono">{fmtInt(k.count)}</span>,
              }))} />
            </Panel>
            <Panel title="역량 질문 검토 상태">
              {statuses.length === 0 ? (
                <p className="p-3 text-xs text-ink-400">-</p>
              ) : (
                <Facts rows={statuses.map(([status, count]) => ({
                  label: CQ_STATUS[status] ?? status,
                  value: <span className={`font-mono ${count === 0 ? 'text-ink-500' : ''}`}>{fmtInt(count)}</span>,
                }))} />
              )}
            </Panel>
          </div>

          <Panel title="최근 변경한 정의" sub={documents.recent.length > 0 ? `${documents.recent.length}개` : undefined}>
            {documents.recent.length === 0 ? (
              <p className="p-3 text-xs text-ink-400">저장된 정의가 없습니다</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="table">
                  <thead>
                    <tr>
                      <th>종류</th>
                      <th>이름</th>
                      <th>ID</th>
                      <th className="num">버전</th>
                      <th>변경 시각</th>
                    </tr>
                  </thead>
                  <tbody>
                    {documents.recent.map((d) => (
                      <tr key={`${d.kind}-${d.id}`}>
                        <td><span className="tag">{DEFINITION_KIND[d.kind] ?? d.kind}</span></td>
                        <td>{d.name || '-'}</td>
                        <td><Mono>{d.id}</Mono></td>
                        <td className="num">{fmtInt(d.version)}</td>
                        <td className="font-mono text-2xs text-ink-400 whitespace-nowrap">{fmtLocal(d.updated_at)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Panel>
        </div>
      )}
    </Section>
  );
}
