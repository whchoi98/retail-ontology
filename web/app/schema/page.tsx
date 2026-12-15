'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, Search as SearchIcon } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { DomainGlyph } from '@/components/graph/DomainGlyph';
import { SchemaGraph } from '@/components/graph/SchemaGraph';
import { ClassTables, FieldList, RelationTable } from '@/components/SchemaViews';
import { ontologySchema as declaredSchema, type OntologySchema } from '@/lib/definitions-client';
import { errorText } from '@/lib/http';
import {
  CLASSES, DOMAINS, RELATIONS, RELATION_TYPES, TOTAL_NODES,
  classMeta, classesIn, domainOf, relationsOf,
} from '@/lib/ontology-meta';
import { fmtInt } from '@/lib/format';

const STANDARD_KIND: Record<string, string> = { global: '국제 표준', korea: '한국 기준' };

/** One relationship of the class in view: its type and the class at the other end. */
function RelationRow({ type, other, onPick }: { type: string; other: string; onPick: (label: string) => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={() => onPick(other)}
        className="-mx-2 flex h-8 w-[calc(100%+1rem)] items-center gap-2 rounded-md px-2 text-left transition-colors hover:bg-ink-800"
      >
        <span className="truncate font-mono text-2xs text-ink-400">{type}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-ink-100">
          <DomainGlyph domain={domainOf(other)} />
          {classMeta(other)?.ko ?? other}
        </span>
      </button>
    </li>
  );
}

type Tab = 'graph' | 'classes' | 'relations';

const TABS: { id: Tab; label: string }[] = [
  { id: 'graph', label: '그래프' },
  { id: 'classes', label: '클래스와 속성' },
  { id: 'relations', label: '관계' },
];

export default function SchemaPage() {
  // The graph and the class list are the registry (lib/ontology-meta.ts); the
  // API adds what only the database knows: how many nodes Neptune holds per
  // class, and the list of standards.
  const [tab, setTab] = useState<Tab>('graph');
  const [data, setData] = useState<api.SchemaResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const panelRef = useRef<HTMLElement>(null);

  // The declared schema (ontology/registry.py joined with data/schemas.py):
  // one request for the side panel's properties and both table tabs. It reads
  // no database, so a failure here is the API, not Neptune.
  const [declared, setDeclared] = useState<OntologySchema | null>(null);
  const [declaredError, setDeclaredError] = useState<string | null>(null);
  const [declaredAttempt, setDeclaredAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setDeclaredError(null);
    declaredSchema(controller.signal)
      .then(setDeclared)
      .catch((e) => { if (!controller.signal.aborted) setDeclaredError(errorText(e)); });
    return () => controller.abort();
  }, [declaredAttempt]);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    api.ontologySchema()
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : String(e)); });
    return () => { cancelled = true; };
  }, [attempt]);

  // Neptune's count when it answered with one; the synthetic dataset otherwise.
  const liveCounts = data && Object.keys(data.node_counts).length > 0 ? data.node_counts : null;
  const live = liveCounts !== null;
  const countOf = (label: string): number | undefined =>
    liveCounts ? liveCounts[label] ?? 0 : classMeta(label)?.count;
  const totalNodes = liveCounts
    ? Object.values(liveCounts).reduce((sum, n) => sum + n, 0)
    : TOTAL_NODES;
  const totalEdges = live && data
    ? Object.values(data.edge_counts).reduce((sum, n) => sum + n, 0)
    : undefined;

  // A pick from the list below brings the panel (and the graph) back into view.
  const pickFromList = (label: string) => {
    setSelected(label);
    panelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };

  const f = filter.trim().toLowerCase();
  const visible = CLASSES.filter(
    (c) => !f || c.label.toLowerCase().includes(f) || c.ko.toLowerCase().includes(f) || c.desc.toLowerCase().includes(f),
  );

  const meta = selected ? classMeta(selected) : undefined;
  const relations = selected ? relationsOf(selected) : null;
  const selectedCount = meta ? countOf(meta.label) : undefined;
  const selectedClass = selected ? declared?.classes.find((c) => c.label === selected) : undefined;

  return (
    <>
      <PageHeader
        title="온톨로지 스키마"
        meta={`클래스 ${CLASSES.length}개, 관계 유형 ${RELATION_TYPES}개, 클래스 간 관계 ${RELATIONS.length}개`}
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <div role="tablist" aria-label="온톨로지 스키마 보기" className="seg self-start">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`schema-tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`schema-panel-${t.id}`}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>

        {tab !== 'graph' && (
          <div role="tabpanel" id={`schema-panel-${tab}`} aria-labelledby={`schema-tab-${tab}`}>
            {declaredError && (
              <div className="notice notice-bad flex items-center gap-3" role="alert">
                <span className="min-w-0 flex-1 break-words">선언된 스키마를 불러오지 못했습니다. {declaredError}</span>
                <button
                  type="button"
                  onClick={() => setDeclaredAttempt((n) => n + 1)}
                  className="btn btn-sm btn-secondary shrink-0"
                >
                  다시 시도
                </button>
              </div>
            )}
            {!declared && !declaredError && <p className="text-sm text-ink-500">스키마를 불러오는 중입니다</p>}
            {declared && tab === 'classes' && <ClassTables schema={declared} />}
            {declared && tab === 'relations' && <RelationTable schema={declared} />}
          </div>
        )}

        {tab === 'graph' && (
        <div
          role="tabpanel"
          id="schema-panel-graph"
          aria-labelledby="schema-tab-graph"
          className="flex flex-col gap-5"
        >
        {error && (
          <div className="notice notice-warn flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">
              Neptune 적재 수를 불러오지 못해 합성 데이터셋 기준 수치를 표시합니다. {error}
            </span>
            <button type="button" onClick={() => setAttempt((n) => n + 1)} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_320px]">
          <SchemaGraph selected={selected} onSelect={setSelected} height={600} />

          {/* The class in view: what it is, how many nodes, what it connects to. */}
          <aside ref={panelRef} className="card scroll-mt-20 overflow-y-auto p-4 xl:h-[600px]" aria-live="polite">
            {meta && relations ? (
              <>
                <div className="flex items-center gap-2 text-xs text-ink-400">
                  <DomainGlyph domain={domainOf(meta.label)} />
                  {domainOf(meta.label).ko}
                </div>
                <h2 className="mt-1 text-base font-medium text-ink-100">{meta.ko}</h2>
                <div className="mt-2 flex items-center gap-2">
                  <span className="tag">{meta.label}</span>
                  <span className="font-mono text-2xs text-ink-500 tabular-nums">
                    {selectedCount === undefined ? '노드 수 집계 없음' : `노드 ${fmtInt(selectedCount)}개`}
                  </span>
                </div>
                <p className="mt-3 text-xs leading-5 text-ink-400">{meta.desc}</p>

                {relations.out.length > 0 && (
                  <div className="mt-4">
                    <div className="label mb-1">나가는 관계</div>
                    <ul>
                      {relations.out.map(([, type, target]) => (
                        <RelationRow key={`${type}-${target}`} type={type} other={target} onPick={setSelected} />
                      ))}
                    </ul>
                  </div>
                )}
                {relations.in.length > 0 && (
                  <div className="mt-4">
                    <div className="label mb-1">들어오는 관계</div>
                    <ul>
                      {relations.in.map(([source, type]) => (
                        <RelationRow key={`${source}-${type}`} type={type} other={source} onPick={setSelected} />
                      ))}
                    </ul>
                  </div>
                )}

                <div className="mt-4">
                  <div className="label mb-1">속성</div>
                  {selectedClass ? (
                    <FieldList cls={selectedClass} onPick={setSelected} />
                  ) : declaredError ? (
                    <p className="text-xs leading-5 text-ink-500">
                      속성을 불러오지 못했습니다.{' '}
                      <button
                        type="button"
                        onClick={() => setDeclaredAttempt((n) => n + 1)}
                        className="text-accent-400 transition-colors hover:text-ink-100"
                      >
                        다시 시도
                      </button>
                    </p>
                  ) : (
                    <p className="text-xs text-ink-500">속성을 불러오는 중입니다</p>
                  )}
                </div>

                {meta.slug && (
                  <Link href={`/objects/${meta.slug}`} className="btn btn-sm btn-secondary mt-4 w-full">
                    {meta.ko} 객체 탐색
                    <ArrowRight strokeWidth={1.5} aria-hidden />
                  </Link>
                )}
              </>
            ) : (
              <>
                <h2 className="text-sm font-medium text-ink-100">클래스를 선택하세요</h2>
                <p className="mt-2 text-xs leading-5 text-ink-400">
                  그래프나 아래 목록에서 클래스를 누르면 설명과 관계를 표시합니다.
                  색과 모양은 도메인을 나타내고 화살표는 관계의 방향입니다.
                </p>
                <dl className="mt-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between">
                    <dt className="text-ink-400">노드</dt>
                    <dd className="font-mono text-ink-100 tabular-nums">{fmtInt(totalNodes)}</dd>
                  </div>
                  {totalEdges !== undefined && (
                    <div className="flex items-center justify-between">
                      <dt className="text-ink-400">관계</dt>
                      <dd className="font-mono text-ink-100 tabular-nums">{fmtInt(totalEdges)}</dd>
                    </div>
                  )}
                </dl>
                <p className="mt-4 text-xs leading-5 text-ink-500">
                  {live ? '수치는 현재 Neptune에 적재된 수입니다' : '수치는 합성 데이터셋 기준입니다'}
                </p>
              </>
            )}
          </aside>
        </div>

        {data && data.standards.length > 0 && (
          <section>
            <h2 className="label mb-2">적용 표준</h2>
            <ul className="card divide-y divide-ink-700 overflow-hidden">
              {data.standards.map((s) => (
                <li key={s.label} className="flex h-10 items-center gap-4 px-4">
                  <span className="w-36 shrink-0 truncate text-sm text-ink-100">{s.label}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-ink-400">{s.scope}</span>
                  <span className="shrink-0 text-xs text-ink-500">{STANDARD_KIND[s.kind] ?? s.kind}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section>
          <div className="flex items-center gap-4">
            <h2 className="label">클래스 목록</h2>
            <div className="relative ml-auto w-full max-w-xs">
              <SearchIcon
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
                strokeWidth={1.5}
                aria-hidden
              />
              <input
                className="field pl-9"
                placeholder="클래스 이름 또는 설명"
                aria-label="클래스 필터"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              />
            </div>
          </div>

          {visible.length === 0 && <p className="mt-4 text-sm text-ink-500">일치하는 클래스가 없습니다</p>}

          {DOMAINS.map((d) => {
            const items = classesIn(d.id).filter((c) => visible.includes(c));
            if (items.length === 0) return null;
            return (
              <div key={d.id} className="mt-4">
                <div className="flex h-8 items-center gap-2 text-xs text-ink-400">
                  <DomainGlyph domain={d} />
                  {d.ko}
                </div>
                <ul className="card divide-y divide-ink-700 overflow-hidden">
                  {items.map((c) => {
                    const on = selected === c.label;
                    const count = countOf(c.label);
                    return (
                      <li key={c.label}>
                        <button
                          type="button"
                          onClick={() => pickFromList(c.label)}
                          aria-pressed={on}
                          className={[
                            'flex h-10 w-full items-center gap-4 px-4 text-left transition-colors',
                            on ? 'bg-ink-800' : 'hover:bg-ink-800/60',
                          ].join(' ')}
                        >
                          <span className="w-28 shrink-0 truncate text-sm text-ink-100">{c.ko}</span>
                          <span className="w-36 shrink-0 truncate font-mono text-2xs text-ink-400">{c.label}</span>
                          <span className="min-w-0 flex-1 truncate text-xs text-ink-400">{c.desc}</span>
                          <span className="w-16 shrink-0 text-right font-mono text-2xs text-ink-400 tabular-nums">
                            {count === undefined ? '-' : fmtInt(count)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </section>
        </div>
        )}
      </div>
    </>
  );
}
