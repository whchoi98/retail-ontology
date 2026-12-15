'use client';

// One rule, opened: its three forms and what the last run found. Only the
// openCypher form runs (on Neptune); SPARQL and SHACL are renderings of the
// same declaration, since no RDF store is deployed.

import { useState } from 'react';

import { RowsTable } from '@/components/metrics/RowsTable';
import {
  RULE_KIND_KO, columnsOf,
  type Rule, type RuleResult,
} from '@/lib/definitions-client';
import { classMeta } from '@/lib/ontology-meta';

type Form = 'cypher' | 'sparql' | 'shacl';

const FORMS: readonly { id: Form; label: string; note: string }[] = [
  {
    id: 'cypher',
    label: 'openCypher',
    note: 'API가 Neptune에 읽기 전용으로 실행하는 형태입니다. 규칙을 어긴 행만 돌려줍니다',
  },
  {
    id: 'sparql',
    label: 'SPARQL',
    note: '같은 규칙을 SPARQL로 옮긴 표현입니다. 배포된 RDF 저장소가 없어 실행하지 않습니다',
  },
  {
    id: 'shacl',
    label: 'SHACL',
    note: '같은 규칙을 SHACL shape으로 옮긴 표현입니다 (ontology/shapes.ttl). 배포된 RDF 저장소가 없어 실행하지 않습니다',
  },
];

/** `more`: the query stopped at the cap, so the real count is that or higher. */
export function violationText(result: RuleResult): string {
  return result.more ? `${result.violations}건 이상` : `${result.violations}건`;
}

function Outcome({ rule, result }: { rule: Rule; result: RuleResult | undefined }) {
  if (!result) {
    return <p className="text-xs text-ink-500">아직 실행하지 않아 결과가 없습니다</p>;
  }
  const latency = typeof result.latency_ms === 'number' ? `, 응답 ${result.latency_ms} ms` : '';
  if (result.status === 'skipped') {
    return <p className="notice notice-warn">{result.detail ?? '이 규칙은 실행하지 않았습니다'}</p>;
  }
  if (result.status === 'error') {
    return (
      <p className="notice notice-bad break-words" role="alert">
        이 규칙의 질의를 실행하지 못했습니다{result.detail ? `. ${result.detail}` : ''}
      </p>
    );
  }
  if (result.status === 'pass') {
    return <p className="text-xs text-ink-400">규칙을 어긴 행이 없습니다{latency}</p>;
  }
  const sample = result.sample ?? [];
  return (
    <div className="space-y-2">
      <p className="text-xs text-ink-100">
        규칙을 어긴 행 {violationText(result)}
        {result.more ? ' (조회를 여기서 멈췄습니다)' : ''}
        <span className="text-ink-500">
          {rule.severity === 'warning' ? ', 권고 규칙이라 경고로 셉니다' : ', 필수 규칙이라 위반으로 셉니다'}
          {latency}
        </span>
      </p>
      {result.detail && <p className="notice">{result.detail}</p>}
      {sample.length > 0 && (
        <>
          <div className="label">
            예시 {sample.length}건{result.violations > sample.length ? ` (${violationText(result)} 중 앞에서부터)` : ''}
          </div>
          <RowsTable columns={columnsOf(sample)} rows={sample} label={`${rule.id} 위반 예시`} />
        </>
      )}
    </div>
  );
}

export function RuleDetail({ rule, result }: { rule: Rule; result: RuleResult | undefined }) {
  const [form, setForm] = useState<Form>('cypher');
  const active = FORMS.find((f) => f.id === form) ?? FORMS[0];
  // Schema and business rules are written in openCypher only: the API sends
  // null for their SPARQL and SHACL forms.
  const text: string | null = rule[form] || null;

  return (
    <div className="space-y-4 px-4 py-4">
      {(rule.labels.length > 0 || rule.rels.length > 0) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {rule.labels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-ink-500">클래스</span>
              {rule.labels.map((l) => (
                <span key={l} className="tag" title={l}>
                  {classMeta(l)?.ko ?? l} <span className="text-ink-500">{l}</span>
                </span>
              ))}
            </div>
          )}
          {rule.rels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-xs text-ink-500">관계</span>
              {rule.rels.map((r) => <span key={r} className="tag">{r}</span>)}
            </div>
          )}
        </div>
      )}

      <div>
        <div className="seg" role="tablist" aria-label={`${rule.id} 표현 형태`}>
          {FORMS.map((f) => (
            <button
              key={f.id}
              type="button"
              role="tab"
              aria-selected={form === f.id}
              onClick={() => setForm(f.id)}
            >
              {f.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-ink-500">{active.note}</p>
        {text ? (
          <pre className="mt-2 max-h-72 overflow-auto whitespace-pre rounded-md border border-ink-700 bg-ink-975 p-3 font-mono text-xs leading-5 text-ink-100">
            {text}
          </pre>
        ) : (
          <p className="notice mt-2">
            {RULE_KIND_KO[rule.kind]} 규칙은 openCypher로만 작성해 {active.label} 표현이 없습니다
          </p>
        )}
      </div>

      <div>
        <div className="label mb-2">마지막 실행 결과</div>
        <Outcome rule={rule} result={result} />
      </div>
    </div>
  );
}
