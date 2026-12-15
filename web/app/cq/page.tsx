'use client';

// Competency questions (CQ): define, share and verify on one screen. A CQ is a
// question the ontology must be able to answer, a read-only query that answers
// it and an expectation about the result. Its link to the ontology is read out
// of the query (the `check` the API returns), never typed in by hand.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Play, RefreshCcw, Square, Trash2, Wand2 } from 'lucide-react';

import { CqCoverage } from '@/components/cq/CqCoverage';
import { CqRegister } from '@/components/cq/CqRegister';
import { CqRuns } from '@/components/cq/CqRuns';
import { CqSuggestion } from '@/components/cq/CqSuggestion';
import { EXPECT_KO, MOVE_LABEL, STATUS_INTO, StatusBadge, expectationText } from '@/components/cq/parts';
import { OntologyCheck, ProblemList } from '@/components/OntologyCheck';
import { PageHeader } from '@/components/PageHeader';
import { StoreNotice } from '@/components/StoreNotice';
import {
  CQ_ROLES, CQ_STATUS_KO, CQ_TRANSITIONS,
  addCqComment, cqCoverage, createCq, cypherParams, deleteCq, failureOf, fmtTime, isAbort,
  listCqs, runAllCqs, runCq, setCqStatus, splitList, suggestCq, toScalar, updateCq,
  type Cq, type CqCoverage as Coverage, type CqInput, type CqRole, type CqRunAll, type CqStatus,
  type CqSuggestion as Suggestion, type ExpectationKind, type Failure, type Scalar, type StoreBackend,
} from '@/lib/definitions-client';
import { ApiError } from '@/lib/http';
import {
  CQ_COMMENT_MAX, CQ_CYPHER_MAX, CQ_EXPECT_TEXT_MAX, CQ_QUESTION_MAX, CQ_STATUS_NOTE_MAX,
} from '@/lib/input-limits';
import { useLatestRequest } from '@/lib/use-latest-request';

const NEW = '__new__';
const MAX_GAPS = 12;
// A verification reads at most 100 rows, so "N행 이하" can only be told apart
// below that: the API refuses max_rows above 99 (min_rows goes to 100).
const MAX_ROWS = 100;
// The API bounds how many parameters and gaps a question holds, not how long
// one is. These keep a pasted page out of a single value.
const PARAM_VALUE_MAX = 200;
const GAPS_TEXT_MAX = 400;

const EXPECT_KINDS = Object.keys(EXPECT_KO) as ExpectationKind[];

const valueCap = (kind: ExpectationKind) => (kind === 'max_rows' ? MAX_ROWS - 1 : MAX_ROWS);

/** The expectation value as typed, held to what the kind allows. */
function capValue(kind: ExpectationKind, value: string): string {
  const n = Number(value);
  return value.trim() !== '' && Number.isFinite(n) && n > valueCap(kind) ? String(valueCap(kind)) : value;
}

interface ParamDraft { value: string; numeric: boolean }
interface Draft {
  question: string;
  role: CqRole | '';
  cypher: string;
  params: Record<string, ParamDraft>;
  kind: ExpectationKind;
  value: string;
  text: string;
  gaps: string;
}

const EMPTY: Draft = {
  question: '', role: '', cypher: '', params: {}, kind: 'min_rows', value: '1', text: '', gaps: '',
};

const paramDrafts = (params: Record<string, Scalar> | undefined): Record<string, ParamDraft> =>
  Object.fromEntries(
    Object.entries(params ?? {}).map(([k, v]) => [k, { value: String(v), numeric: typeof v === 'number' }]),
  );

function draftOf(doc: Cq): Draft {
  return {
    question: doc.question,
    role: doc.role ?? '',
    cypher: doc.cypher ?? '',
    params: paramDrafts(doc.params),
    kind: doc.expectation?.kind ?? 'min_rows',
    value: String(doc.expectation?.value ?? 1),
    text: doc.expectation?.text ?? '',
    gaps: (doc.gaps ?? []).join(', '),
  };
}

/** What is sent: one value per `$name` the query uses (the API refuses both a
 *  missing and an unused one), numbers where the row says so. */
function inputOf(d: Draft): CqInput {
  const params: Record<string, Scalar> = {};
  for (const name of cypherParams(d.cypher)) {
    const p = d.params[name];
    params[name] = toScalar(p?.value ?? '', p?.numeric ?? false);
  }
  const n = Math.trunc(Number(d.value));
  return {
    question: d.question.trim(),
    role: d.role || null,
    cypher: d.cypher,
    params,
    expectation: {
      kind: d.kind,
      value: Number.isFinite(n) ? Math.min(valueCap(d.kind), Math.max(0, n)) : 0,
      text: d.text.trim(),
    },
    gaps: splitList(d.gaps, MAX_GAPS),
  };
}

const sameInput = (a: Draft, b: Draft) => JSON.stringify(inputOf(a)) === JSON.stringify(inputOf(b));

type Busy = 'save' | 'suggest' | 'run' | 'runAll' | 'status' | 'comment' | 'delete';
/** A read the page can walk away from. A write is never cut off half-way. */
const STOPPABLE: readonly Busy[] = ['suggest', 'run', 'runAll'];

/** What an action runs on: a question id, `NEW`, or null for the whole register. */
interface Target { kind: Busy; on: string | null }
interface ActionFailure extends Failure, Target {
  /** A repeat could go differently (network, 5xx). A refusal would be refused again. */
  retryable: boolean;
}

const REFUSED: Record<Busy, string> = {
  save: '이 내용으로는 저장할 수 없습니다',
  suggest: '제안을 요청할 수 없습니다',
  run: '검증을 실행할 수 없습니다',
  runAll: '전체 검증을 실행할 수 없습니다',
  status: '상태를 바꿀 수 없습니다',
  comment: '의견을 등록할 수 없습니다',
  delete: '삭제할 수 없습니다',
};

/** The action as a noun, for a request that never reached the API. */
const WHAT: Record<Busy, string> = {
  save: '저장',
  suggest: '제안',
  run: '검증',
  runAll: '전체 검증',
  status: '상태 변경',
  comment: '의견 등록',
  delete: '삭제',
};

type View = 'cqs' | 'coverage';

export default function CqPage() {
  const [cqs, setCqs] = useState<Cq[] | null>(null);
  const [store, setStore] = useState<StoreBackend | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [coverageError, setCoverageError] = useState<string | null>(null);
  const [view, setView] = useState<View>('cqs');
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  // What the editor started from and the stored version that was. An edit is
  // sent with this version, so a save by someone else in between is a 409 and
  // not a silent overwrite.
  const [base, setBase] = useState<{ draft: Draft; version: number | null }>({ draft: EMPTY, version: null });
  // The question asked for while the editor holds unsaved changes.
  const [pending, setPending] = useState<string | null>(null);
  const [busy, setBusy] = useState<Target | null>(null);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const [stopped, setStopped] = useState<Target | null>(null);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const [applied, setApplied] = useState(false);
  const [runAll, setRunAll] = useState<CqRunAll | null>(null);
  const [note, setNote] = useState('');
  const [comment, setComment] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const beginLoad = useLatestRequest();
  const beginAction = useLatestRequest();
  const beginCoverage = useLatestRequest();
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef<Target | null>(null);
  busyRef.current = busy;
  // Counts how often the editor was pointed at another question, so an answer
  // that arrives late can tell whether the editor still shows what it left.
  const epoch = useRef(0);
  const lastMove = useRef<CqStatus | null>(null);
  // 「중단」 replaces the button that had focus; once the request has ended,
  // focus goes to the button that comes back in its place.
  const suggestButton = useRef<HTMLButtonElement>(null);
  const runButton = useRef<HTMLButtonElement>(null);
  const runAllButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef<Busy | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (busy !== null || refocus.current === null) return;
    const kind = refocus.current;
    refocus.current = null;
    const button = kind === 'suggest' ? suggestButton : kind === 'run' ? runButton : runAllButton;
    button.current?.focus();
  }, [busy]);

  const current = useMemo(
    () => (selected && selected !== NEW ? cqs?.find((c) => c.id === selected) ?? null : null),
    [cqs, selected],
  );
  const isNew = selected === NEW;
  const runs = current?.runs ?? [];
  const comments = current?.comments ?? [];
  /** The editor differs from what it started from (an empty form for a new question). */
  const unsaved = !sameInput(draft, base.draft);
  /** The stored question moved on (another tab, another person) since the editor opened it. */
  const stale = current !== null && base.version !== null && current.version !== base.version;
  const paramNames = useMemo(() => cypherParams(draft.cypher), [draft.cypher]);
  const mutating = busy !== null && !STOPPABLE.includes(busy.kind);

  const approved = useMemo(() => (cqs ?? []).filter((c) => c.status === 'approved').length, [cqs]);

  /** Fill the editor from a stored question (null: an empty form). */
  const rebase = useCallback((doc: Cq | null) => {
    const next = doc ? draftOf(doc) : EMPTY;
    setDraft(next);
    setBase({ draft: next, version: doc ? doc.version : null });
  }, []);

  // Nothing typed, so follow the stored question when it changes under the editor.
  useEffect(() => {
    if (stale && !unsaved && current) rebase(current);
  }, [stale, unsaved, current, rebase]);

  /** Point the editor at a question (null: a new one). Whatever was typed is dropped. */
  const open = useCallback((doc: Cq | null) => {
    epoch.current += 1;
    // A suggestion belongs to the question being typed; nobody is waiting for it now.
    if (busyRef.current?.kind === 'suggest') abortRef.current?.abort();
    setSelected(doc ? doc.id : NEW);
    rebase(doc);
    setPending(null);
    setFailure((f) => (f && f.kind === 'runAll' ? f : null));
    setStopped((s) => (s && s.kind === 'runAll' ? s : null));
    setSuggestion(null);
    setApplied(false);
    setNote('');
    setComment('');
    setConfirmDelete(false);
  }, [rebase]);

  /** Coverage is derived from every CQ, so it is read again after anything that changes one. */
  const refreshCoverage = useCallback(async () => {
    const isCurrent = beginCoverage();
    setCoverageError(null);
    try {
      const body = await cqCoverage();
      if (isCurrent()) setCoverage(body);
    } catch (e) {
      if (isCurrent()) setCoverageError(failureOf(e).message);
    }
  }, [beginCoverage]);

  // Load on mount and again on a reload (`attempt`). The open question stays
  // open with what was typed, unless it is gone or `discard` asks for the
  // stored copy.
  const [attempt, setAttempt] = useState(0);
  const keep = useRef<{ id: string | null; discard: boolean }>({ id: null, discard: false });
  useEffect(() => {
    const isCurrent = beginLoad();
    setLoading(true);
    listCqs().then(
      (body) => {
        if (!isCurrent()) return;
        setLoading(false);
        setLoadError(null);
        setCqs(body.cqs);
        setStore(body.store);
        const { id, discard } = keep.current;
        keep.current = { id: null, discard: false };
        const still = body.cqs.find((c) => c.id === id) ?? null;
        if (discard || !(id === NEW || still)) open(still ?? body.cqs[0] ?? null);
        void refreshCoverage();
      },
      (e) => {
        if (!isCurrent()) return;
        setLoading(false);
        setLoadError(failureOf(e).message);
      },
    );
  }, [attempt, beginLoad, open, refreshCoverage]);

  function reload(discard = false) {
    keep.current = { id: selected, discard };
    setAttempt((n) => n + 1);
  }

  /** Open a question from the list or the coverage view, unless that would
   *  silently drop unsaved edits or cut into a write. */
  function requestOpen(doc: Cq | null) {
    if (mutating) return;
    if (doc && doc.id === selected) return;
    if (unsaved) {
      setPending(doc ? doc.id : NEW);
      return;
    }
    open(doc);
  }

  function jump(id: string) {
    setView('cqs');
    const doc = cqs?.find((c) => c.id === id);
    if (doc) requestOpen(doc);
  }

  const patch = (change: Partial<Draft>) => setDraft((d) => ({ ...d, ...change }));
  const patchParam = (name: string, change: Partial<ParamDraft>) =>
    setDraft((d) => ({
      ...d,
      params: { ...d.params, [name]: { ...(d.params[name] ?? { value: '', numeric: false }), ...change } },
    }));

  /** Put a returned CQ into the register without touching what is being typed. */
  const replace = (doc: Cq) => setCqs((list) => (list ?? []).map((c) => (c.id === doc.id ? doc : c)));

  /** Runs one API action. `done` gets `here`: the editor still shows the
   *  question the action started on. */
  async function act<T>(
    kind: Busy,
    call: (signal: AbortSignal) => Promise<T>,
    done: (result: T, here: boolean) => void,
  ) {
    const isCurrent = beginAction();
    const controller = new AbortController();
    abortRef.current = controller;
    const target: Target = { kind, on: kind === 'runAll' ? null : selected };
    const startedIn = epoch.current;
    const here = () => kind === 'runAll' || epoch.current === startedIn;
    setBusy(target);
    setFailure(null);
    setStopped(null);
    try {
      const result = await call(controller.signal);
      if (isCurrent()) done(result, here());
    } catch (e) {
      if (!isCurrent()) return;
      if (isAbort(e)) {
        if (here()) setStopped(target);
      } else {
        // The API's own sentence when it answered; otherwise say what was not sent.
        const answered = e instanceof ApiError;
        const found = failureOf(e);
        setFailure({
          ...found,
          ...target,
          message: answered ? found.message : `${WHAT[kind]} 요청을 보내지 못했습니다. ${found.message}`,
          retryable: !answered || e.status >= 500,
        });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (isCurrent()) setBusy(null);
    }
  }

  /** 「중단」: stop waiting for a read. The API is not told, so a verification
   *  it already started still finishes and is kept in the history. */
  function stop() {
    refocus.current = busyRef.current?.kind ?? null;
    abortRef.current?.abort();
  }

  const suggest = () =>
    act('suggest', (signal) => suggestCq(draft.question.trim(), draft.role || null, signal), (s, here) => {
      if (!here) return;
      setSuggestion(s);
      setApplied(false);
    });

  /** Fills the editor from the suggestion. Nothing is sent: saving stays a separate, deliberate step. */
  function applySuggestion() {
    if (!suggestion) return;
    const gaps = splitList([draft.gaps, ...suggestion.gaps].join(','), MAX_GAPS).join(', ');
    if (suggestion.cypher.trim() === '') patch({ gaps });
    else patch({ cypher: suggestion.cypher, params: paramDrafts(suggestion.params), gaps });
    setApplied(true);
  }

  const save = () =>
    act(
      'save',
      () => (current
        ? updateCq(current.id, { ...inputOf(draft), version: base.version ?? current.version })
        : createCq(inputOf(draft))),
      (saved, here) => {
        setCqs((list) => {
          const rest = (list ?? []).filter((c) => c.id !== saved.id);
          return [...rest, saved].sort((a, b) => a.id.localeCompare(b.id));
        });
        if (here) {
          setSelected(saved.id);
          rebase(saved);
          setApplied(false);
        }
        void refreshCoverage();
      },
    );

  const verify = () => {
    if (current) void act('run', (signal) => runCq(current.id, signal), replace);
  };

  const verifyAll = () =>
    act('runAll', (signal) => runAllCqs(signal), (result) => {
      setRunAll(result);
      const byId = new Map(result.cqs.map((c) => [c.id, c]));
      setCqs((list) => (list ?? []).map((c) => byId.get(c.id) ?? c));
    });

  const move = (to: CqStatus) => {
    if (!current) return;
    lastMove.current = to;
    void act('status', () => setCqStatus(current.id, to, note.trim()), (doc, here) => {
      replace(doc);
      if (here) setNote('');
      void refreshCoverage();
    });
  };

  const sendComment = () => {
    if (!current || !comment.trim()) return;
    void act('comment', () => addCqComment(current.id, comment.trim()), (doc, here) => {
      replace(doc);
      if (here) setComment('');
    });
  };

  const remove = () => {
    if (!current) return;
    const id = current.id;
    void act('delete', () => deleteCq(id), (_, here) => {
      setCqs((list) => (list ?? []).filter((c) => c.id !== id));
      if (here) open((cqs ?? []).find((c) => c.id !== id) ?? null);
      void refreshCoverage();
    });
  };

  /** The failure of the last action, shown next to the control that caused it. */
  function failed(kinds: Busy[], retry?: () => void) {
    if (!failure || !kinds.includes(failure.kind)) return null;
    if (failure.kind !== 'runAll' && failure.on !== selected) return null;
    const refused = failure.problems.length > 0;
    return (
      <div className="space-y-2">
        <ProblemList title={refused ? REFUSED[failure.kind] : failure.message} problems={failure.problems} />
        {failure.conflict && (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => reload(true)}>
              저장된 내용 다시 불러오기
            </button>
            <span className="text-xs text-ink-500">다시 불러오면 지금 편집한 내용은 사라집니다</span>
          </div>
        )}
        {failure.retryable && retry && (
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>다시 시도</button>
            {failure.storeDown && (
              <span className="text-xs text-ink-500">정의 저장소가 응답하지 않았습니다. 잠시 뒤 다시 시도하세요</span>
            )}
          </div>
        )}
      </div>
    );
  }

  /** Said after 「중단」 on a verification: the page stopped waiting, the API did not stop. */
  function stoppedRun(kind: 'run' | 'runAll') {
    if (!stopped || stopped.kind !== kind) return null;
    if (kind === 'run' && stopped.on !== selected) return null;
    return (
      <div role="status" className="notice flex flex-wrap items-center gap-3">
        <span className="min-w-0 flex-1">
          검증 요청을 중단했습니다. API가 이미 시작한 검증은 끝까지 실행되어 이력에 남을 수 있습니다
        </span>
        <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => reload()}>
          목록 새로고침
        </button>
      </div>
    );
  }

  const running = busy?.kind === 'run' && busy.on === selected;
  const runningElsewhere = busy?.kind === 'run' && busy.on !== selected ? busy.on : null;
  const failedElsewhere = failure && failure.kind === 'run' && failure.on !== selected ? failure : null;
  const pendingDoc = pending && pending !== NEW ? cqs?.find((c) => c.id === pending) ?? null : null;

  const meta = cqs === null
    ? '온톨로지가 답해야 하는 질문, 검증 질의, 기대 결과'
    : `질문 ${cqs.length}건, 승인 ${approved}건, 저장소 ${store === 'postgres' ? 'Aurora PostgreSQL' : '메모리'}, 검증은 Neptune 읽기 전용 질의`;

  return (
    <>
      <PageHeader title="역량 질문" meta={meta} />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <p className="max-w-3xl text-sm leading-6 text-ink-400">
          역량 질문(Competency Question)은 온톨로지가 답해야 하는 업무 질문입니다. 질문마다 읽기 전용 검증
          질의와 기대 결과를 두고, 질의가 쓰는 클래스와 관계를 선언된 온톨로지와 대조합니다. 온톨로지나
          데이터를 바꾼 뒤에는 전체 검증으로 답하지 못하게 된 질문을 찾습니다.
        </p>

        <StoreNotice store={store} />

        {loadError && (
          <div role="alert" className="notice notice-bad flex items-center gap-3">
            <span className="min-w-0 flex-1 break-words">역량 질문을 불러오지 못했습니다. {loadError}</span>
            <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => reload()}>
              다시 시도
            </button>
          </div>
        )}
        {cqs === null && !loadError && (
          <p className="flex items-center gap-2 text-sm text-ink-500">
            <span className="live-dot" aria-hidden /> 역량 질문을 불러오는 중
          </p>
        )}

        {cqs !== null && (
          <>
            {/* ── view switch and the regression run ── */}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <div className="seg" role="group" aria-label="보기">
                <button type="button" aria-pressed={view === 'cqs'} onClick={() => setView('cqs')}>
                  질문 {cqs.length}건
                </button>
                <button type="button" aria-pressed={view === 'coverage'} onClick={() => setView('coverage')}>
                  온톨로지 커버리지
                </button>
              </div>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={loading || mutating}
                aria-busy={loading}
                onClick={() => reload()}
                title="저장소에서 목록을 다시 읽습니다. 편집 중인 내용은 그대로 둡니다"
              >
                {loading ? <span className="live-dot" aria-hidden /> : <RefreshCcw strokeWidth={1.5} aria-hidden />}
                새로고침
              </button>
              <div className="flex-1" />
              {runAll && busy?.kind !== 'runAll' && (
                <p role="status" className="font-mono text-xs text-ink-100">
                  {runAll.total}건 중 통과 {runAll.pass}, 실패 {runAll.fail}, 검증하지 못함 {runAll.skipped}, 오류 {runAll.error}
                </p>
              )}
              {busy?.kind === 'runAll' ? (
                <button key="stop-all" type="button" className="btn btn-secondary btn-sm" onClick={stop}>
                  <Square strokeWidth={1.5} aria-hidden /> 중단
                </button>
              ) : (
                <button
                  key="run-all"
                  ref={runAllButton}
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy !== null || cqs.length === 0}
                  onClick={verifyAll}
                  title="폐기하지 않은 질문을 모두 다시 검증합니다"
                >
                  <Play strokeWidth={1.5} aria-hidden /> 전체 검증
                </button>
              )}
            </div>
            {busy?.kind === 'runAll' && (
              <p role="status" className="flex items-center gap-2 text-xs text-ink-400">
                <span className="live-dot" aria-hidden /> 폐기하지 않은 질문을 모두 검증하는 중
              </p>
            )}
            {runAll && busy?.kind !== 'runAll' && runAll.skipped > 0 && (
              <p className="text-xs text-ink-500">
                검증하지 못한 질문 {runAll.skipped}건은 통과로 세지 않습니다. 그래프에 연결하지 못했거나 검증
                질의가 없는 질문입니다
              </p>
            )}
            {failed(['runAll'], verifyAll)}
            {stoppedRun('runAll')}
            {failedElsewhere && (
              <div role="alert" className="notice notice-bad">
                {failedElsewhere.on} 질문의 검증 요청이 실패했습니다. {failedElsewhere.message}
              </div>
            )}

            {view === 'coverage' && (
              <>
                {coverageError && (
                  <div role="alert" className="notice notice-bad flex items-center gap-3">
                    <span className="min-w-0 flex-1 break-words">커버리지를 불러오지 못했습니다. {coverageError}</span>
                    <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => void refreshCoverage()}>
                      다시 시도
                    </button>
                  </div>
                )}
                {coverage && <CqCoverage coverage={coverage} onOpen={jump} />}
                {!coverage && !coverageError && (
                  <p className="flex items-center gap-2 text-sm text-ink-500">
                    <span className="live-dot" aria-hidden /> 커버리지를 계산하는 중
                  </p>
                )}
              </>
            )}

            {view === 'cqs' && (
              <div className="grid items-start gap-5 lg:grid-cols-[24rem_minmax(0,1fr)]">
                <CqRegister
                  cqs={cqs}
                  selected={selected}
                  runningOn={busy?.kind === 'run' ? busy.on : null}
                  disabled={mutating}
                  onOpen={requestOpen}
                  onNew={() => requestOpen(null)}
                />

                {/* ── one CQ ── */}
                <div className="flex min-w-0 flex-col gap-5">
                  {pending && (
                    <div role="alert" className="notice notice-warn flex flex-wrap items-center gap-3">
                      <span className="min-w-0 flex-1">
                        저장하지 않은 변경이 있습니다. {pending === NEW ? '새 질문을' : `${pending} 질문을`} 열면 변경이 사라집니다
                      </span>
                      <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => open(pendingDoc)}>
                        변경을 버리고 이동
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm shrink-0" onClick={() => setPending(null)}>
                        계속 편집
                      </button>
                    </div>
                  )}

                  {/* 1. define */}
                  <section className="card space-y-4 p-4" aria-label="질문 정의">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-medium text-ink-100">1. 정의</h2>
                      {current ? (
                        <>
                          <span className="sku-tag">{current.id}</span>
                          <span className="font-mono text-2xs text-ink-500">v{current.version}</span>
                          <StatusBadge status={current.status} />
                          {current.builtin && <span className="tag font-sans">기본 제공</span>}
                          <span className="font-mono text-2xs text-ink-500">수정 {fmtTime(current.updated_at)} UTC</span>
                        </>
                      ) : (
                        <span className="text-xs text-ink-500">새 질문입니다. 저장하면 id가 붙고 초안 상태로 시작합니다</span>
                      )}
                      {unsaved && !isNew && <span className="badge badge-warn">저장하지 않은 변경</span>}
                    </div>

                    <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_12rem]">
                      <label className="block">
                        <span className="label">질문</span>
                        <textarea
                          className="field mt-1"
                          rows={2}
                          value={draft.question}
                          maxLength={CQ_QUESTION_MAX}
                          placeholder="예: 임산부가 피해야 하는 성분이 든 상품은 무엇인가"
                          onChange={(e) => patch({ question: e.target.value })}
                        />
                      </label>
                      <label className="block">
                        <span className="label">묻는 역할</span>
                        <select
                          className="field mt-1"
                          value={draft.role}
                          onChange={(e) => patch({ role: e.target.value as CqRole | '' })}
                        >
                          <option value="">지정 안 함</option>
                          {CQ_ROLES.map((r) => <option key={r.id} value={r.id}>{r.ko}</option>)}
                        </select>
                      </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                      {busy?.kind === 'suggest' ? (
                        <button key="stop-suggest" type="button" className="btn btn-secondary" onClick={stop}>
                          <Square strokeWidth={1.5} aria-hidden /> 중단
                        </button>
                      ) : (
                        <button
                          key="suggest"
                          ref={suggestButton}
                          type="button"
                          className="btn btn-secondary"
                          disabled={busy !== null || !draft.question.trim()}
                          onClick={suggest}
                        >
                          <Wand2 strokeWidth={1.5} aria-hidden /> 제안 받기
                        </button>
                      )}
                      {busy?.kind === 'suggest' ? (
                        <span role="status" className="flex items-center gap-2 text-xs text-ink-400">
                          <span className="live-dot" aria-hidden /> 질문에서 클래스와 관계를 찾는 중
                        </span>
                      ) : (
                        <span className="text-xs text-ink-500">
                          질문에서 클래스와 관계, 온톨로지에 없는 개념, 검증 질의 초안을 찾습니다
                        </span>
                      )}
                    </div>
                    {stopped?.kind === 'suggest' && (
                      <p role="status" className="notice">제안 요청을 중단했습니다</p>
                    )}
                    {failed(['suggest'], suggest)}
                    {suggestion && <CqSuggestion suggestion={suggestion} onApply={applySuggestion} />}
                    {applied && (
                      <p role="status" className="notice">초안을 편집기에 적용했습니다. 아직 저장하지 않았습니다</p>
                    )}

                    <label className="block">
                      <span className="label">검증 질의 (읽기 전용 Cypher, 비워 두면 질문만 저장)</span>
                      <textarea
                        aria-label="검증 질의"
                        className="field mt-1 font-mono text-xs leading-5"
                        rows={7}
                        spellCheck={false}
                        value={draft.cypher}
                        maxLength={CQ_CYPHER_MAX}
                        onChange={(e) => patch({ cypher: e.target.value })}
                      />
                    </label>

                    {paramNames.length > 0 && (
                      <div>
                        <div className="label">매개변수 값 (검증할 때 쓰는 값)</div>
                        <ul className="mt-1.5 max-w-2xl space-y-2">
                          {paramNames.map((name) => {
                            const p = draft.params[name] ?? { value: '', numeric: false };
                            return (
                              <li key={name} className="grid grid-cols-[8rem_minmax(0,1fr)_5rem] items-center gap-2">
                                <span className="truncate font-mono text-xs text-ink-400" title={`$${name}`}>${name}</span>
                                <input
                                  aria-label={`$${name} 값`}
                                  className="field min-w-0 font-mono text-xs"
                                  value={p.value}
                                  maxLength={PARAM_VALUE_MAX}
                                  onChange={(e) => patchParam(name, { value: e.target.value })}
                                />
                                <select
                                  aria-label={`$${name} 형식`}
                                  className="field"
                                  value={p.numeric ? 'number' : 'string'}
                                  onChange={(e) => patchParam(name, { numeric: e.target.value === 'number' })}
                                >
                                  <option value="string">문자</option>
                                  <option value="number">숫자</option>
                                </select>
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    )}

                    <div className="grid gap-3 xl:grid-cols-[14rem_10rem_minmax(0,1fr)]">
                      <label className="block">
                        <span className="label">기대 결과</span>
                        <select
                          className="field mt-1"
                          value={draft.kind}
                          onChange={(e) => {
                            const kind = e.target.value as ExpectationKind;
                            patch({ kind, value: capValue(kind, draft.value) });
                          }}
                        >
                          {EXPECT_KINDS.map((k) => <option key={k} value={k}>{EXPECT_KO[k]}</option>)}
                        </select>
                      </label>
                      {draft.kind === 'contains' ? (
                        <label className="block xl:col-span-2">
                          <span className="label">찾을 문자열</span>
                          <input
                            className="field mt-1"
                            value={draft.text}
                            maxLength={CQ_EXPECT_TEXT_MAX}
                            onChange={(e) => patch({ text: e.target.value })}
                          />
                        </label>
                      ) : (
                        <label className="block">
                          <span className="label">N (0에서 {valueCap(draft.kind)}까지)</span>
                          <input
                            type="number"
                            aria-label="기대 행 수"
                            min={0}
                            max={valueCap(draft.kind)}
                            className="field mt-1 font-mono"
                            value={draft.value}
                            onChange={(e) => patch({ value: capValue(draft.kind, e.target.value) })}
                          />
                        </label>
                      )}
                      <label className={`block ${draft.kind === 'contains' ? 'xl:col-span-3' : ''}`}>
                        <span className="label">온톨로지에 없는 개념 (쉼표로 구분, {MAX_GAPS}개까지)</span>
                        <input
                          aria-label="온톨로지에 없는 개념"
                          className="field mt-1"
                          value={draft.gaps}
                          maxLength={GAPS_TEXT_MAX}
                          placeholder="예: 반품, 매장"
                          onChange={(e) => patch({ gaps: e.target.value })}
                        />
                      </label>
                    </div>
                    {draft.kind === 'max_rows' && (
                      <p className="text-xs text-ink-500">N을 0으로 두면 결과가 한 행도 없어야 통과합니다</p>
                    )}

                    {stale && unsaved && current && (
                      <div role="alert" className="notice notice-warn flex flex-wrap items-center gap-3">
                        <span className="min-w-0 flex-1">
                          이 질문은 편집을 시작한 뒤 v{current.version}으로 다시 저장되었습니다. 지금 편집한 내용은
                          v{base.version} 기준이라 그대로는 저장되지 않습니다
                        </span>
                        <button type="button" className="btn btn-secondary btn-sm shrink-0" onClick={() => rebase(current)}>
                          저장된 내용으로 바꾸기
                        </button>
                      </div>
                    )}
                    {failed(['save'], save)}
                    {failed(['delete'], remove)}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busy !== null || !(isNew || unsaved) || !draft.question.trim()}
                        onClick={save}
                      >
                        {busy?.kind === 'save' ? '저장 중' : '저장'}
                      </button>
                      {unsaved && !isNew && current && (
                        <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => rebase(current)}>
                          되돌리기
                        </button>
                      )}
                      {current?.status === 'approved' && unsaved && (
                        <span className="text-xs text-warn">승인된 질문의 내용을 바꾸면 검토 중으로 돌아갑니다</span>
                      )}
                      <div className="flex-1" />
                      {/* A seeded CQ is written once and shared: the API refuses to delete it. */}
                      {current?.builtin && (
                        <span className="text-xs text-ink-500">기본 제공 질문은 삭제하지 않고 폐기합니다</span>
                      )}
                      {current && !current.builtin && !confirmDelete && (
                        <button type="button" className="btn btn-ghost" disabled={busy !== null} onClick={() => setConfirmDelete(true)}>
                          <Trash2 strokeWidth={1.5} aria-hidden /> 삭제
                        </button>
                      )}
                      {current && !current.builtin && confirmDelete && (
                        <>
                          <span className="text-xs text-ink-400">{current.id} 질문을 삭제합니다. 되돌릴 수 없습니다</span>
                          <button type="button" className="btn btn-danger" disabled={busy !== null} onClick={remove}>
                            {busy?.kind === 'delete' ? '삭제 중' : '삭제 확인'}
                          </button>
                          <button type="button" className="btn btn-ghost" disabled={busy?.kind === 'delete'} onClick={() => setConfirmDelete(false)}>
                            취소
                          </button>
                        </>
                      )}
                    </div>
                  </section>

                  {current && (
                    <>
                      {/* 2. link to the ontology + verify */}
                      <section className="card space-y-4 p-4" aria-label="온톨로지 연결과 검증">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm font-medium text-ink-100">2. 온톨로지 연결과 검증</h2>
                          <span className="text-xs text-ink-500">
                            저장된 질의 v{current.version} 기준{unsaved ? '. 편집 중인 내용은 저장해야 반영됩니다' : ''}
                          </span>
                        </div>
                        <OntologyCheck check={current.check} />
                        {(current.gaps ?? []).length > 0 && (
                          <div className="flex items-start gap-3">
                            <div className="w-24 shrink-0 pt-0.5 text-xs text-warn">없는 개념</div>
                            <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
                              {current.gaps.map((g) => <span key={g} className="badge badge-warn">{g}</span>)}
                            </div>
                          </div>
                        )}

                        <div className="flex flex-wrap items-center gap-3 border-t border-ink-700 pt-4">
                          {running ? (
                            <button key="stop-run" type="button" className="btn btn-secondary" onClick={stop}>
                              <Square strokeWidth={1.5} aria-hidden /> 중단
                            </button>
                          ) : (
                            <button
                              key="run"
                              ref={runButton}
                              type="button"
                              className="btn btn-primary"
                              disabled={busy !== null || unsaved || current.check.empty}
                              onClick={verify}
                            >
                              <Play strokeWidth={1.5} aria-hidden /> 검증
                            </button>
                          )}
                          {running ? (
                            <span role="status" className="flex items-center gap-2 text-xs text-ink-400">
                              <span className="live-dot" aria-hidden /> 그래프에 검증 질의를 보내는 중
                            </span>
                          ) : (
                            <span className="text-xs text-ink-500">
                              기대: {expectationText(current.expectation)}
                              {current.check.empty ? '. 검증 질의를 저장해야 검증할 수 있습니다' : ''}
                              {!current.check.empty && unsaved ? '. 저장한 뒤 검증할 수 있습니다' : ''}
                              {runningElsewhere ? `. ${runningElsewhere} 질문의 검증이 끝나면 실행할 수 있습니다` : ''}
                            </span>
                          )}
                        </div>

                        {failed(['run'], verify)}
                        {stoppedRun('run')}
                        <CqRuns key={current.id} runs={runs} />
                      </section>

                      {/* 3. share */}
                      <section className="card space-y-4 p-4" aria-label="검토와 공유">
                        <div className="flex flex-wrap items-center gap-2">
                          <h2 className="text-sm font-medium text-ink-100">3. 검토와 공유</h2>
                          <StatusBadge status={current.status} />
                          {current.status === 'approved' && current.approved_by && (
                            <span className="font-mono text-2xs text-ink-500">승인 {current.approved_by}</span>
                          )}
                        </div>
                        <p className="text-xs leading-5 text-ink-500">
                          초안, 검토 중, 승인 순서로 진행합니다. 검토 요청과 승인에는 검증 질의가 필요하고, 승인은
                          온톨로지 검사를 통과하고 마지막 검증이 실패나 오류가 아니어야 합니다.
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            aria-label="상태 변경 메모"
                            className="field min-w-0 flex-1 basis-56"
                            value={note}
                            maxLength={CQ_STATUS_NOTE_MAX}
                            placeholder="상태 변경 메모 (선택)"
                            onChange={(e) => setNote(e.target.value)}
                          />
                          {CQ_TRANSITIONS[current.status].map((to) => (
                            <button
                              key={to}
                              type="button"
                              className={to === 'retired' ? 'btn btn-ghost' : 'btn btn-secondary'}
                              disabled={busy !== null || unsaved}
                              onClick={() => move(to)}
                            >
                              {MOVE_LABEL[current.status][to] ?? CQ_STATUS_KO[to]}
                            </button>
                          ))}
                        </div>
                        {unsaved && <p className="text-xs text-ink-500">저장하지 않은 변경이 있으면 상태를 바꾸지 못합니다</p>}
                        {failed(['status'], () => { if (lastMove.current) move(lastMove.current); })}

                        <div className="border-t border-ink-700 pt-4">
                          <div className="label">의견과 상태 변경 {comments.length}건</div>
                          {comments.length === 0 ? (
                            <p className="mt-1 text-xs text-ink-500">아직 의견이 없습니다</p>
                          ) : (
                            <ul className="mt-2 space-y-2">
                              {comments.map((c, i) => (
                                <li key={`${c.at}-${i}`} className="text-sm leading-6">
                                  <span className="font-mono text-2xs text-ink-500">{fmtTime(c.at)} UTC, {c.by}</span>
                                  {c.kind === 'status' ? (
                                    <p className="break-words text-xs text-ink-400">
                                      상태를 {c.to ? STATUS_INTO[c.to] : '다음 단계로'} 바꿈{c.text ? `. ${c.text}` : ''}
                                    </p>
                                  ) : (
                                    <p className="whitespace-pre-wrap break-words text-ink-100">{c.text}</p>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                          <form
                            className="mt-3 flex items-end gap-2"
                            onSubmit={(e) => { e.preventDefault(); sendComment(); }}
                          >
                            <textarea
                              aria-label="의견"
                              className="field min-w-0 flex-1"
                              rows={2}
                              value={comment}
                              maxLength={CQ_COMMENT_MAX}
                              placeholder="검토 의견을 남기세요"
                              onChange={(e) => setComment(e.target.value)}
                            />
                            <button type="submit" className="btn btn-secondary shrink-0" disabled={busy !== null || !comment.trim()}>
                              {busy?.kind === 'comment' ? '등록 중' : '의견 등록'}
                            </button>
                          </form>
                          {failed(['comment'], sendComment)}
                        </div>
                      </section>
                    </>
                  )}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
