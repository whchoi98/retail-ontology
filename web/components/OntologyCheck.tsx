// The static check of a saved query against the ontology registry: which classes
// and relationships it names, and which names the ontology does not have. This is
// the link between a competency question or a metric and the ontology.

import type { CypherCheck } from '@/lib/definitions-client';
import { classMeta } from '@/lib/ontology-meta';

/** Reasons the API gave for refusing something. */
export function ProblemList({ title, problems }: { title: string; problems: string[] }) {
  return (
    <div role="alert" className="notice notice-bad">
      <div>{title}</div>
      {problems.length > 0 && (
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {problems.map((p, i) => <li key={i}>{p}</li>)}
        </ul>
      )}
    </div>
  );
}

function Names({ label, children }: { label: string; children: React.ReactNode[] }) {
  if (children.length === 0) return null;
  return (
    <div className="flex items-start gap-3">
      <div className="w-24 shrink-0 pt-0.5 text-xs text-ink-500">{label}</div>
      <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

export function OntologyCheck({ check }: { check: CypherCheck }) {
  if (check.empty) {
    return <p className="text-xs text-ink-500">검증 질의가 없어 온톨로지와 연결되지 않았습니다</p>;
  }
  const missing = [
    ...check.unknown_labels.map((n) => ({ kind: '클래스', name: n })),
    ...check.unknown_rels.map((n) => ({ kind: '관계', name: n })),
    ...check.bad_patterns.map((n) => ({ kind: '방향', name: n })),
    ...check.unknown_props.map((n) => ({ kind: '속성', name: n })),
    ...check.unknown_rel_props.map((n) => ({ kind: '관계 속성', name: n })),
  ];
  const known = check.labels.filter((l) => !check.unknown_labels.includes(l));
  const knownRels = check.rels.filter((r) => !check.unknown_rels.includes(r));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {check.ok ? (
          <span className="badge badge-ok">온톨로지 검사 통과</span>
        ) : !check.read_only ? (
          <span className="badge badge-bad">읽기 전용이 아닌 구문 {check.blocked_clause}</span>
        ) : (
          <span className="badge badge-warn">온톨로지에 없는 이름 {missing.length}건</span>
        )}
        <span className="text-xs text-ink-500">선언된 온톨로지와 대조한 결과이며 그래프는 조회하지 않습니다</span>
      </div>
      <Names label="클래스">
        {known.map((l) => (
          <span key={l} className="tag" title={l}>
            {classMeta(l)?.ko ?? l} <span className="font-mono text-ink-500">{l}</span>
          </span>
        ))}
      </Names>
      <Names label="관계">
        {knownRels.map((r) => <span key={r} className="tag font-mono">{r}</span>)}
      </Names>
      <Names label="매개변수">
        {check.params.map((p) => <span key={p} className="tag font-mono">${p}</span>)}
      </Names>
      {missing.length > 0 && (
        <div className="flex items-start gap-3">
          <div className="w-24 shrink-0 pt-0.5 text-xs text-warn">온톨로지에 없음</div>
          <ul className="min-w-0 flex-1 space-y-1">
            {missing.map((m, i) => (
              <li key={i} className="flex items-center gap-2 text-xs text-ink-100">
                <span className="badge badge-warn">{m.kind}</span>
                <span className="break-all font-mono">{m.name}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {check.not_loaded.length > 0 && (
        <div className="flex items-start gap-3">
          <div className="w-24 shrink-0 pt-0.5 text-xs text-ink-500">데이터 없음</div>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap gap-1.5">
              {check.not_loaded.map((n) => <span key={n} className="tag font-mono">{n}</span>)}
            </div>
            <p className="text-xs text-ink-500">
              선언되어 있지만 적재되는 데이터가 없어 이 이름을 거치는 질의는 빈 결과를 돌려줍니다
            </p>
          </div>
        </div>
      )}
    </div>
  );
}
