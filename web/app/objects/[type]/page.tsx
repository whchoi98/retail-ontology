'use client';

import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { useParams } from 'next/navigation';
import { PanelRightClose, PanelRightOpen, Search as SearchIcon } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { DomainGlyph } from '@/components/graph/DomainGlyph';
import { classBySlug, classMeta, domainOf } from '@/lib/ontology-meta';
import { fmtInt } from '@/lib/format';

const CytoscapeView = dynamic(
  () => import('@/components/graph/CytoscapeView').then((m) => m.CytoscapeView),
  { ssr: false },
);

const LIST_LIMIT = 30;

function formatValue(v: unknown): string {
  if (v == null || v === '') return '-';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

export default function ObjectTypePage() {
  const params = useParams<{ type: string }>();
  // Class meta (name, description, domain) comes from lib/ontology-meta.ts, the
  // one registry the sidebar, the home page and the graph legend also read.
  const meta = classBySlug(params.type);
  const typeName = meta?.ko ?? params.type;
  const domain = domainOf(meta?.label);

  const [list, setList] = useState<api.ObjectListResponse | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [listAttempt, setListAttempt] = useState(0);
  const [filter, setFilter] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The detail in view belongs to the page's class (a list pick) or to the
  // class of a neighbour tapped in the graph; this slug says which.
  const [detailSlug, setDetailSlug] = useState(params.type);
  const [detail, setDetail] = useState<api.ObjectDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailAttempt, setDetailAttempt] = useState(0);
  const [inspectorOpen, setInspectorOpen] = useState(true);

  // List: reload when the class changes. `cancelled` drops a response that
  // lands after the page moved on to another class.
  useEffect(() => {
    let cancelled = false;
    setList(null);
    setListError(null);
    setSelectedId(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailSlug(params.type);
    setFilter('');
    api.listObjects(params.type, LIST_LIMIT)
      .then((res) => { if (!cancelled) setList(res); })
      .catch((e) => { if (!cancelled) setListError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [params.type, listAttempt]);

  // Open the first object once the list arrives.
  useEffect(() => {
    if (list && list.items.length && !selectedId) setSelectedId(list.items[0].id);
  }, [list, selectedId]);

  // Detail: a superseded request (two quick picks) can neither draw the first
  // object under the second one's highlight nor end its loading state early.
  useEffect(() => {
    if (!selectedId) { setDetail(null); return; }
    let cancelled = false;
    setDetailLoading(true);
    setDetailError(null);
    api.getObjectDetail(detailSlug, selectedId)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch((e) => {
        if (cancelled) return;
        // Drop the previous object: its title and properties must not sit
        // under the row that failed to load.
        setDetail(null);
        setDetailError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [detailSlug, selectedId, detailAttempt]);

  const filteredItems = useMemo(() => {
    if (!list) return [];
    const f = filter.trim().toLowerCase();
    if (!f) return list.items;
    return list.items.filter(
      (it) => it.name.toLowerCase().includes(f) || it.id.toLowerCase().includes(f),
    );
  }, [list, filter]);

  // A tap re-centres the graph on the tapped object. Classes without an
  // explorer page (Nutrient, Promotion, Route) have no detail endpoint.
  function handleNodeTap(id: string, label: string) {
    const slug = classMeta(label)?.slug;
    if (!id || !slug) return;
    setDetailSlug(slug);
    setSelectedId(id);
    setInspectorOpen(true);
  }

  const neighbors = detail
    ? Object.entries(detail.neighbor_summary).map(([label, count]) => ({
        label, count, ko: classMeta(label)?.ko ?? label, domain: domainOf(label),
      }))
    : [];
  const detailDomain = detail ? domainOf(detail.label) : domain;
  const detailTypeName = detail ? classMeta(detail.label)?.ko ?? detail.label : typeName;

  return (
    <div className="flex min-h-screen flex-col xl:h-screen">
      <PageHeader
        title={typeName}
        meta={meta ? `${meta.label} 노드 상위 ${LIST_LIMIT}개와 1-hop 이웃` : undefined}
      />

      <div
        className={[
          'grid min-h-0 flex-1 grid-cols-1 xl:grid-rows-[minmax(0,1fr)]',
          inspectorOpen
            ? 'xl:grid-cols-[280px_minmax(0,1fr)_320px]'
            : 'xl:grid-cols-[280px_minmax(0,1fr)]',
        ].join(' ')}
      >
        {/* List */}
        <aside className="flex max-h-80 min-h-0 flex-col border-b border-ink-700 bg-ink-900 xl:max-h-none xl:border-b-0 xl:border-r">
          <div className="px-4 pb-3 pt-4">
            <div className="flex items-center gap-2 text-xs text-ink-400">
              <DomainGlyph domain={domain} />
              <span>{domain.ko}</span>
              {meta && <span className="tag ml-auto">{meta.label}</span>}
            </div>
            {meta?.desc && <p className="mt-2 text-xs leading-5 text-ink-500">{meta.desc}</p>}
          </div>
          <div className="border-b border-ink-700 px-4 pb-3">
            <div className="relative">
              <SearchIcon
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
                strokeWidth={1.5}
                aria-hidden
              />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="이름 또는 ID"
                aria-label={`${typeName} 필터`}
                className="field pl-9"
              />
            </div>
            {list && (
              <div className="mt-2 font-mono text-2xs text-ink-500 tabular-nums">
                {fmtInt(filteredItems.length)} / 전체 {fmtInt(list.total)}
              </div>
            )}
          </div>
          <ul className="flex-1 overflow-y-auto py-1">
            {listError && (
              <li className="notice notice-bad m-3 flex flex-col gap-2" role="alert">
                <span className="break-words">목록을 불러오지 못했습니다. {listError}</span>
                <button type="button" onClick={() => setListAttempt((n) => n + 1)} className="btn btn-sm btn-secondary self-start">
                  다시 시도
                </button>
              </li>
            )}
            {!list && !listError && <li className="px-4 py-3 text-xs text-ink-500">목록을 불러오는 중</li>}
            {list && filteredItems.length === 0 && (
              <li className="px-4 py-3 text-xs text-ink-500">
                {list.items.length === 0 ? '적재된 객체가 없습니다' : '일치하는 객체가 없습니다'}
              </li>
            )}
            {filteredItems.map((it) => {
              const active = it.id === selectedId && detailSlug === params.type;
              return (
                <li key={it.id} className="px-2">
                  <button
                    type="button"
                    onClick={() => { setDetailSlug(params.type); setSelectedId(it.id); }}
                    aria-current={active ? 'true' : undefined}
                    className={[
                      'flex h-12 w-full flex-col justify-center rounded-md px-2 text-left transition-colors',
                      active ? 'bg-ink-800 shadow-[inset_0_1px_0_rgb(255_255_255/0.05)]' : 'hover:bg-ink-800/60',
                    ].join(' ')}
                  >
                    <span className={`block w-full truncate text-sm text-ink-100 ${active ? 'font-medium' : ''}`}>
                      {it.name}
                    </span>
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="truncate font-mono text-2xs text-ink-500">{it.id}</span>
                      {it.rank_score > 0 && (
                        <span className="font-mono text-2xs text-ink-500 tabular-nums" title="목록 순위 점수">
                          {it.rank_score}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* Graph: the 1-hop neighbourhood of the object in view */}
        <section className="relative flex min-h-[560px] flex-col gap-3 p-4 xl:min-h-0">
          <div className="flex h-8 min-w-0 items-center gap-3">
            {detail ? (
              <>
                <span className="flex shrink-0 items-center gap-2 text-xs text-ink-400">
                  <DomainGlyph domain={detailDomain} />
                  {detailTypeName}
                </span>
                <span className="truncate text-sm font-medium text-ink-100">{detail.name}</span>
                <span className="sku-tag shrink">{detail.id}</span>
              </>
            ) : (
              <span className="text-sm text-ink-500">객체를 선택하세요</span>
            )}
            <button
              type="button"
              onClick={() => setInspectorOpen((v) => !v)}
              aria-expanded={inspectorOpen}
              className="btn btn-sm btn-secondary ml-auto shrink-0"
            >
              {inspectorOpen
                ? <PanelRightClose strokeWidth={1.5} aria-hidden />
                : <PanelRightOpen strokeWidth={1.5} aria-hidden />}
              {inspectorOpen ? '속성 접기' : '속성 펴기'}
            </button>
          </div>

          {detailLoading && (
            <div className="flex flex-1 items-center justify-center gap-2 text-sm text-ink-400">
              <span className="live-dot" aria-hidden /> 그래프를 불러오는 중
            </div>
          )}
          {detailError && !detailLoading && (
            <div className="notice notice-bad flex items-center gap-3" role="alert">
              <span className="min-w-0 flex-1 break-words">객체를 불러오지 못했습니다. {detailError}</span>
              <button type="button" onClick={() => setDetailAttempt((n) => n + 1)} className="btn btn-sm btn-secondary shrink-0">
                다시 시도
              </button>
            </div>
          )}
          {!detailLoading && !detailError && detail && (
            <div className="min-h-0 flex-1">
              <CytoscapeView
                graph={detail.subgraph}
                anchorIds={[detail.id]}
                onNodeTap={handleNodeTap}
                height="100%"
                detail={false}
                hint="노드를 누르면 그 객체를 중심으로 다시 표시합니다"
              />
            </div>
          )}
          {!detailLoading && !detail && !detailError && (
            <div className="flex flex-1 items-center justify-center text-sm text-ink-500">
              왼쪽 목록에서 객체를 선택하면 1-hop 관계 그래프를 표시합니다
            </div>
          )}
        </section>

        {/* Inspector */}
        {inspectorOpen && (
          <aside className="flex min-h-0 flex-col border-t border-ink-700 bg-ink-900 xl:border-l xl:border-t-0">
            {detail ? (
              <div className="flex-1 overflow-y-auto">
                <div className="border-b border-ink-700 p-4">
                  <div className="flex items-center gap-2 text-xs text-ink-400">
                    <DomainGlyph domain={detailDomain} />
                    {detailTypeName}
                  </div>
                  <h2 className="mt-1 break-words text-base font-medium leading-6 text-ink-100">{detail.name}</h2>
                  <div className="mt-2"><span className="sku-tag">{detail.id}</span></div>
                </div>

                {neighbors.length > 0 && (
                  <div className="border-b border-ink-700 p-4">
                    <div className="label mb-2">연결된 객체</div>
                    <ul>
                      {neighbors.map((n) => (
                        <li key={n.label} className="flex h-7 items-center gap-2 text-xs">
                          <DomainGlyph domain={n.domain} />
                          <span className="flex-1 truncate text-ink-100">{n.ko}</span>
                          <span className="font-mono text-2xs text-ink-400 tabular-nums">{fmtInt(n.count)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="p-4">
                  <div className="label mb-2">속성</div>
                  <dl className="space-y-3">
                    {Object.entries(detail.properties).map(([k, v]) => (
                      <div key={k}>
                        <dt className="font-mono text-2xs text-ink-500">{k}</dt>
                        <dd className="break-words text-xs leading-5 text-ink-100">{formatValue(v)}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </div>
            ) : (
              <div className="flex flex-1 items-center justify-center px-6 text-center text-sm text-ink-500">
                선택한 객체의 속성과 연결된 객체 수를 표시합니다
              </div>
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
