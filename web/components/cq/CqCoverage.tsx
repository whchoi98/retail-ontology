'use client';

// CQ and ontology coverage: which classes and relationships the verification
// queries name, which none of them does, and which concepts the questions ask
// for that the ontology does not have. Read out of the stored queries, so a
// question without a query covers nothing.

import { useState } from 'react';

import type { CqCoverage as Coverage } from '@/lib/definitions-client';
import { domainById } from '@/lib/ontology-meta';

type Scope = 'uncovered' | 'all';

function Share({ label, covered, total, unit }: { label: string; covered: number; total: number; unit: string }) {
  const pct = total > 0 ? Math.round((covered / total) * 100) : 0;
  return (
    <div className="card p-4">
      <div className="label">{label}</div>
      <div className="mt-1 font-mono text-lg tabular-nums text-ink-100">
        {covered}
        <span className="text-sm text-ink-500">{unit}, 전체 {total}{unit}</span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <div className="meter flex-1" aria-hidden><span style={{ width: `${pct}%` }} /></div>
        <span className="w-9 shrink-0 text-right font-mono text-2xs tabular-nums text-ink-500">{pct}%</span>
      </div>
    </div>
  );
}

/** The questions that exercise a name, each a jump to that question. */
function CqLinks({ ids, onOpen }: { ids: string[]; onOpen: (id: string) => void }) {
  if (ids.length === 0) return <span className="whitespace-nowrap text-ink-500">질문 없음</span>;
  return (
    <span className="flex flex-wrap gap-1.5">
      {ids.map((id) => (
        <button
          key={id}
          type="button"
          className="sku-tag transition-colors hover:border-ink-500 hover:text-ink-100"
          title={`${id} 열기`}
          onClick={() => onOpen(id)}
        >
          {id}
        </button>
      ))}
    </span>
  );
}

export function CqCoverage({ coverage, onOpen }: { coverage: Coverage; onOpen: (id: string) => void }) {
  const [scope, setScope] = useState<Scope>('uncovered');
  const classes = coverage.classes.filter((c) => scope === 'all' || c.cqs.length === 0);
  const relations = coverage.relations.filter((r) => scope === 'all' || r.cqs.length === 0);
  const classesLeft = coverage.classes_total - coverage.classes_covered;
  const relationsLeft = coverage.relations_total - coverage.relations_covered;

  return (
    <div className="flex flex-col gap-5">
      <p className="max-w-3xl text-sm leading-6 text-ink-400">
        폐기하지 않은 질문 {coverage.cq_count}건의 검증 질의가 쓰는 클래스와 관계를 센 값입니다. 검증 질의가
        없는 질문은 세지 않습니다.
      </p>

      <div className="grid gap-4 sm:grid-cols-3">
        <Share label="질문이 있는 클래스" covered={coverage.classes_covered} total={coverage.classes_total} unit="개" />
        <Share label="질문이 있는 관계 유형" covered={coverage.relations_covered} total={coverage.relations_total} unit="개" />
        <div className="card p-4">
          <div className="label">온톨로지에 없는 개념</div>
          <div className="mt-1 font-mono text-lg tabular-nums text-ink-100">
            {coverage.gaps.length}
            <span className="text-sm text-ink-500">개</span>
          </div>
          <p className="mt-2 text-xs leading-5 text-ink-500">질문에 적어 둔 개념과 검증 질의가 쓰는 미선언 이름</p>
        </div>
      </div>

      <section className="card p-4" aria-label="온톨로지에 없는 개념">
        <h2 className="text-sm font-medium text-ink-100">온톨로지에 없는 개념</h2>
        {coverage.gaps.length === 0 ? (
          <p className="mt-2 text-xs text-ink-500">질문이 요구하는 개념이 모두 온톨로지에 있습니다</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {coverage.gaps.map((g) => (
              <li key={g.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span className="badge badge-warn">{g.name}</span>
                <CqLinks ids={g.cqs} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <div className="seg" role="group" aria-label="표시할 범위">
          <button type="button" aria-pressed={scope === 'uncovered'} onClick={() => setScope('uncovered')}>
            질문이 없는 것만
          </button>
          <button type="button" aria-pressed={scope === 'all'} onClick={() => setScope('all')}>
            전체
          </button>
        </div>
        <span className="font-mono text-2xs text-ink-500">
          질문이 없는 클래스 {classesLeft}개, 관계 유형 {relationsLeft}개
        </span>
      </div>

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <section className="card overflow-hidden" aria-label="클래스별 질문">
          <h2 className="px-4 pt-4 text-sm font-medium text-ink-100">클래스 {classes.length}개</h2>
          {classes.length === 0 ? (
            <p className="px-4 pb-4 pt-2 text-xs text-ink-500">모든 클래스에 질문이 있습니다</p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>클래스</th>
                    <th>도메인</th>
                    <th>데이터</th>
                    <th>질문</th>
                  </tr>
                </thead>
                <tbody>
                  {classes.map((c) => (
                    <tr key={c.label}>
                      <td>
                        <span className="whitespace-nowrap">{c.ko}</span>
                        <span className="ml-2 font-mono text-2xs text-ink-500">{c.label}</span>
                      </td>
                      <td className="whitespace-nowrap text-ink-400">{domainById(c.domain).ko}</td>
                      <td className="whitespace-nowrap text-ink-400">{c.loaded ? '적재됨' : '없음'}</td>
                      <td><CqLinks ids={c.cqs} onOpen={onOpen} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="card overflow-hidden" aria-label="관계별 질문">
          <h2 className="px-4 pt-4 text-sm font-medium text-ink-100">관계 유형 {relations.length}개</h2>
          {relations.length === 0 ? (
            <p className="px-4 pb-4 pt-2 text-xs text-ink-500">모든 관계 유형에 질문이 있습니다</p>
          ) : (
            <div className="mt-2 overflow-x-auto">
              <table className="table">
                <thead>
                  <tr>
                    <th>관계</th>
                    <th>출발</th>
                    <th>도착</th>
                    <th>데이터</th>
                    <th>질문</th>
                  </tr>
                </thead>
                <tbody>
                  {relations.map((r) => (
                    <tr key={r.rel}>
                      <td className="font-mono">{r.rel}</td>
                      <td className="font-mono text-2xs text-ink-400">{r.src.join(', ')}</td>
                      <td className="font-mono text-2xs text-ink-400">{r.dst.join(', ')}</td>
                      <td className="whitespace-nowrap text-ink-400">{r.loaded ? '적재됨' : '없음'}</td>
                      <td><CqLinks ids={r.cqs} onOpen={onOpen} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
