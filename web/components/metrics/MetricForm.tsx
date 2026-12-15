'use client';

// The metric editor: a new definition, or a change to a stored one. 「검사」 asks
// the API what it would say without storing anything; 「저장」 stores, and an edit
// carries the version it started from so a save by someone else is not
// overwritten.

import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';

import { OntologyCheck, ProblemList } from '@/components/OntologyCheck';
import {
  createMetric, cypherParams, failureOf, updateMetric, validateMetric,
  type Failure, type Metric, type MetricValidation, type ParamType,
} from '@/lib/definitions-client';
import {
  METRIC_CYPHER_MAX, METRIC_DESCRIPTION_MAX, METRIC_ID_MAX, METRIC_NAME_MAX,
  METRIC_PARAM_DESCRIPTION_MAX, METRIC_PARAM_NAME_MAX, METRIC_UNIT_MAX,
} from '@/lib/input-limits';
import { useLatestRequest } from '@/lib/use-latest-request';
import {
  EMPTY_DRAFT, EMPTY_PARAM, KEYWORDS_TEXT_MAX, MAX_PARAMS, PARAM_TYPE_KO, PARAM_VALUE_MAX,
  draftOf, inputOf, localProblems,
  type Draft, type ParamRow,
} from './metric-draft';

interface Props {
  /** The stored definition being changed, or null for a new one. */
  metric: Metric | null;
  onSaved: (saved: Metric) => void;
  onCancel: () => void;
  /** Reload the list after a save conflict; the draft is dropped. */
  onReload: () => void;
}

export function MetricForm({ metric, onSaved, onCancel, onReload }: Props) {
  const isNew = metric === null;
  const [draft, setDraft] = useState<Draft>(() => (metric ? draftOf(metric) : EMPTY_DRAFT));
  const [failure, setFailure] = useState<Failure | null>(null);
  const [validation, setValidation] = useState<MetricValidation | null>(null);
  const [busy, setBusy] = useState<'save' | 'validate' | null>(null);
  /** The request the shown failure came from, so 「다시 시도」 repeats that one. */
  const [failedAt, setFailedAt] = useState<'save' | 'validate'>('save');
  const begin = useLatestRequest();

  const dirty = isNew || JSON.stringify(inputOf(draft)) !== JSON.stringify(inputOf(draftOf(metric)));
  const used = cypherParams(draft.cypher);
  // The API compares the two as sets: the order of the rows does not matter.
  const outOfStep = [...used].sort().join(',') !== draft.params.map((p) => p.name.trim()).sort().join(',');

  // Any change makes the last answers stale.
  function patch(change: Partial<Draft>) {
    setDraft((d) => ({ ...d, ...change }));
    setValidation(null);
    setFailure(null);
  }
  function patchParam(index: number, change: Partial<ParamRow>) {
    patch({ params: draft.params.map((p, i) => (i === index ? { ...p, ...change } : p)) });
  }

  /** One row per `$name` the query uses, in order: rows it no longer uses go,
   *  new names are added, rows that stay keep what was typed. */
  function syncParams() {
    patch({
      params: used.slice(0, MAX_PARAMS).map(
        (name) => draft.params.find((p) => p.name.trim() === name) ?? { ...EMPTY_PARAM, name },
      ),
    });
  }

  /** False when the form itself can tell the definition will be refused. */
  function ready(): boolean {
    const problems = localProblems(draft, isNew);
    if (problems.length === 0) return true;
    setValidation(null);
    setFailure({ message: problems[0], problems, conflict: false, storeDown: false });
    return false;
  }

  async function validate() {
    if (!ready()) return;
    const isLatest = begin();
    setBusy('validate');
    setFailure(null);
    try {
      const result = await validateMetric(inputOf(draft));
      if (isLatest()) setValidation(result);
    } catch (e) {
      if (isLatest()) {
        setFailedAt('validate');
        setFailure(failureOf(e));
      }
    } finally {
      if (isLatest()) setBusy(null);
    }
  }

  async function save() {
    if (!ready()) return;
    const isLatest = begin();
    setBusy('save');
    setFailure(null);
    setValidation(null);
    try {
      const saved = metric
        ? await updateMetric(metric.id, { ...inputOf(draft), version: metric.version })
        : await createMetric({ ...inputOf(draft), id: draft.id.trim() });
      if (isLatest()) onSaved(saved);
    } catch (e) {
      if (isLatest()) {
        setFailedAt('save');
        setFailure(failureOf(e));
      }
    } finally {
      if (isLatest()) setBusy(null);
    }
  }

  return (
    <section className="card space-y-4 p-4" aria-label={isNew ? '새 지표' : '지표 수정'}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium text-ink-100">{isNew ? '새 지표' : '지표 수정'}</h2>
        {metric && <span className="sku-tag">{metric.id}</span>}
        {metric && <span className="font-mono text-2xs text-ink-500">v{metric.version}에서 시작</span>}
        {!isNew && dirty && <span className="badge badge-warn">저장하지 않은 변경</span>}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {isNew && (
          <label className="block md:col-span-2">
            <span className="label">id (소문자로 시작, 소문자와 숫자와 밑줄, 3자 이상 48자 이하)</span>
            <input
              className="field mt-1 font-mono"
              value={draft.id}
              maxLength={METRIC_ID_MAX}
              placeholder="예: tier_member_count"
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => patch({ id: e.target.value })}
            />
          </label>
        )}
        <label className="block">
          <span className="label">이름</span>
          <input
            className="field mt-1"
            value={draft.name}
            maxLength={METRIC_NAME_MAX}
            placeholder="예: 등급별 회원 수"
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        <label className="block">
          <span className="label">단위</span>
          <input
            className="field mt-1"
            value={draft.unit}
            maxLength={METRIC_UNIT_MAX}
            placeholder="예: 명, 건, 원"
            onChange={(e) => patch({ unit: e.target.value })}
          />
        </label>
        <label className="block md:col-span-2">
          <span className="label">설명</span>
          <textarea
            className="field mt-1"
            rows={2}
            value={draft.description}
            maxLength={METRIC_DESCRIPTION_MAX}
            onChange={(e) => patch({ description: e.target.value })}
          />
        </label>
        <label className="block md:col-span-2">
          <span className="label">검색어 (쉼표로 구분, 12개까지. 에이전트가 지표를 찾을 때 씁니다)</span>
          <input
            className="field mt-1"
            value={draft.keywords}
            maxLength={KEYWORDS_TEXT_MAX}
            placeholder="예: 매출, 거래, 카테고리"
            onChange={(e) => patch({ keywords: e.target.value })}
          />
        </label>
        <label className="block md:col-span-2">
          <span className="flex items-baseline justify-between gap-3">
            <span className="label">Cypher (읽기 전용, 클래스를 하나 이상 지정. 값은 $이름 매개변수로 받습니다)</span>
            <span className="shrink-0 font-mono text-2xs text-ink-500">{draft.cypher.length}자, 최대 {METRIC_CYPHER_MAX}자</span>
          </span>
          <textarea
            className="field mt-1 font-mono text-xs leading-5"
            rows={8}
            spellCheck={false}
            value={draft.cypher}
            maxLength={METRIC_CYPHER_MAX}
            placeholder={'MATCH (m:Member)-[:HAS_TIER]->(t:MembershipTier)\nRETURN t.tier_id AS tier_id, count(m) AS members'}
            onChange={(e) => patch({ cypher: e.target.value })}
          />
        </label>
      </div>

      <div>
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div className="label">매개변수 {draft.params.length}개 (8개까지)</div>
          <div className="flex flex-wrap items-center gap-2">
            {outOfStep && <span className="text-xs text-warn">Cypher가 쓰는 $이름과 목록이 다릅니다</span>}
            <button type="button" className="btn btn-sm btn-ghost" onClick={syncParams}>
              Cypher에서 가져오기
            </button>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              disabled={draft.params.length >= MAX_PARAMS}
              onClick={() => patch({ params: [...draft.params, { ...EMPTY_PARAM }] })}
            >
              <Plus strokeWidth={1.5} aria-hidden /> 추가
            </button>
          </div>
        </div>
        {draft.params.length === 0 ? (
          <p className="text-xs text-ink-500">매개변수 없이 실행하는 지표입니다</p>
        ) : (
          <ul className="space-y-2">
            {draft.params.map((p, i) => (
              <li
                key={i}
                className="grid grid-cols-2 gap-2 rounded-md border border-ink-700 p-2 xl:grid-cols-[10rem_6rem_minmax(0,1fr)_minmax(0,1fr)_auto_auto]"
              >
                <input
                  aria-label={`매개변수 ${i + 1} 이름`}
                  className="field font-mono text-xs"
                  placeholder="이름"
                  value={p.name}
                  maxLength={METRIC_PARAM_NAME_MAX}
                  spellCheck={false}
                  onChange={(e) => patchParam(i, { name: e.target.value })}
                />
                <select
                  aria-label={`매개변수 ${i + 1} 형식`}
                  className="field"
                  value={p.type}
                  onChange={(e) => patchParam(i, { type: e.target.value as ParamType })}
                >
                  {(Object.keys(PARAM_TYPE_KO) as ParamType[]).map((t) => (
                    <option key={t} value={t}>{PARAM_TYPE_KO[t]}</option>
                  ))}
                </select>
                <input
                  aria-label={`매개변수 ${i + 1} 기본값`}
                  className="field font-mono text-xs"
                  placeholder="기본값"
                  value={p.def}
                  maxLength={PARAM_VALUE_MAX}
                  onChange={(e) => patchParam(i, { def: e.target.value })}
                />
                <input
                  aria-label={`매개변수 ${i + 1} 예시`}
                  className="field font-mono text-xs"
                  placeholder="예시"
                  value={p.example}
                  maxLength={PARAM_VALUE_MAX}
                  onChange={(e) => patchParam(i, { example: e.target.value })}
                />
                <label className="flex h-9 cursor-pointer items-center gap-2 text-xs text-ink-400">
                  <input
                    type="checkbox"
                    checked={p.required}
                    onChange={(e) => patchParam(i, { required: e.target.checked })}
                    className="h-4 w-4 accent-accent-400"
                  />
                  필수
                </label>
                <button
                  type="button"
                  aria-label={`매개변수 ${i + 1} 삭제`}
                  className="btn btn-sm btn-ghost w-9 justify-self-end px-0"
                  onClick={() => patch({ params: draft.params.filter((_, j) => j !== i) })}
                >
                  <Trash2 strokeWidth={1.5} aria-hidden />
                </button>
                {/* Its own line: a description is a sentence, the values above are tokens. */}
                <input
                  aria-label={`매개변수 ${i + 1} 설명`}
                  className="field col-span-2 xl:col-span-6"
                  placeholder="설명"
                  value={p.description}
                  maxLength={METRIC_PARAM_DESCRIPTION_MAX}
                  onChange={(e) => patchParam(i, { description: e.target.value })}
                />
              </li>
            ))}
          </ul>
        )}
      </div>

      {failure && failure.problems.length > 0 && (
        <ProblemList title="이 정의는 저장할 수 없습니다" problems={failure.problems} />
      )}
      {failure && failure.problems.length === 0 && (
        <div role="alert" className="notice notice-bad flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-1 break-words">
            {failure.storeDown ? '정의 저장소가 응답하지 않았습니다. 저장된 것은 없습니다' : failure.message}
          </span>
          {failure.conflict ? (
            <>
              <span className="text-ink-400">다시 불러오면 편집 중인 내용은 사라집니다</span>
              <button type="button" onClick={onReload} className="btn btn-sm btn-secondary shrink-0">
                다시 불러오기
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={failedAt === 'validate' ? validate : save}
              disabled={busy !== null}
              className="btn btn-sm btn-secondary shrink-0"
            >
              다시 시도
            </button>
          )}
        </div>
      )}
      {validation && !validation.ok && (
        <ProblemList title="이 정의는 저장할 수 없습니다" problems={validation.problems} />
      )}
      {validation?.ok && (
        <p role="status" className="notice">검사를 통과했습니다. 아직 저장하지 않았습니다</p>
      )}
      {validation && <OntologyCheck check={validation.check} />}

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className="btn btn-secondary" disabled={busy !== null} onClick={validate}>
          {busy === 'validate' ? '검사 중' : '검사'}
        </button>
        <button type="button" className="btn btn-primary" disabled={busy !== null || !dirty} onClick={save}>
          {busy === 'save' ? '저장 중' : '저장'}
        </button>
        <button type="button" className="btn btn-ghost" disabled={busy === 'save'} onClick={onCancel}>
          취소
        </button>
        <span className="text-xs text-ink-500">검사는 저장하지 않고 온톨로지와 대조만 합니다</span>
      </div>
    </section>
  );
}
