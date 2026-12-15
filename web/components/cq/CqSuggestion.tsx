// What `POST /cq/suggest` drew out of a question: the classes and
// relationships it needs, where a traversal starts, the concepts the ontology
// lacks and a draft verification query. It is a draft: applying it fills the
// editor and saves nothing.

import { OntologyCheck } from '@/components/OntologyCheck';
import type { CqSuggestion as Suggestion } from '@/lib/definitions-client';
import { classMeta } from '@/lib/ontology-meta';

export function CqSuggestion({ suggestion, onApply }: { suggestion: Suggestion; onApply: () => void }) {
  const hasDraft = suggestion.cypher.trim() !== '';
  return (
    <div className="space-y-3 rounded-md border border-ink-700 bg-ink-950 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="tag">{suggestion.source === 'model' ? '모델 제안' : '규칙 기반 제안'}</span>
        <span className="text-xs text-ink-500">
          제안은 초안입니다. 적용해도 저장되지 않으니 검토한 뒤 저장하세요
        </span>
      </div>
      {suggestion.guardrail_blocked && (
        <p role="status" className="notice notice-warn">
          가드레일이 질문을 막아 모델을 호출하지 않았습니다. 아래는 규칙 기반 제안입니다
        </p>
      )}
      {!suggestion.guardrail_blocked && suggestion.source === 'rules' && (
        <p role="status" className="notice">
          모델이 답하지 못해 질문에 나온 낱말로 클래스를 찾았습니다
        </p>
      )}

      <div>
        <div className="label">클래스 {suggestion.classes.length}개</div>
        {suggestion.classes.length === 0 ? (
          <p className="mt-1 text-xs text-ink-500">이 질문에 맞는 클래스를 찾지 못했습니다</p>
        ) : (
          <ul className="mt-1.5 space-y-1.5">
            {suggestion.classes.map((c) => (
              <li key={c.label} className="flex flex-wrap items-baseline gap-2 text-xs">
                <span className="tag">
                  <span className="font-sans text-ink-100">{c.ko || classMeta(c.label)?.ko || c.label}</span>
                  {c.label}
                </span>
                {suggestion.entry_class === c.label && <span className="badge badge-ok">탐색 시작</span>}
                {!c.loaded && <span className="badge badge-warn">적재된 데이터 없음</span>}
                {c.reason && <span className="min-w-0 text-ink-400">{c.reason}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {suggestion.relations.length > 0 && (
        <div>
          <div className="label">관계 {suggestion.relations.length}개</div>
          <ul className="mt-1.5 space-y-1 font-mono text-xs text-ink-100">
            {suggestion.relations.map((r, i) => (
              <li key={i} className="break-all">({r.src})-[:{r.rel}]-&gt;({r.dst})</li>
            ))}
          </ul>
        </div>
      )}

      {suggestion.gaps.length > 0 && (
        <div>
          <div className="label">온톨로지에 없는 개념</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {suggestion.gaps.map((g) => <span key={g} className="badge badge-warn">{g}</span>)}
          </div>
        </div>
      )}

      {hasDraft ? (
        <div className="space-y-2">
          <div className="label">검증 질의 초안</div>
          <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-ink-700 bg-ink-975 p-3 font-mono text-xs leading-5 text-ink-100">
            {suggestion.cypher}
          </pre>
          <OntologyCheck check={suggestion.check} />
        </div>
      ) : (
        <p className="text-xs text-ink-500">
          검증 질의 초안을 만들지 못했습니다. 위 클래스와 관계를 참고해 직접 작성하세요
        </p>
      )}

      {(hasDraft || suggestion.gaps.length > 0) && (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onApply}>
          {hasDraft ? '초안을 편집기에 적용' : '없는 개념을 편집기에 적용'}
        </button>
      )}
    </div>
  );
}
