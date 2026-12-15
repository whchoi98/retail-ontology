'use client';

// Ontology rules: the checks declared once in `ontology/rules.py`, each shown
// in three forms. The API runs the openCypher form on Neptune; SPARQL and SHACL
// are renderings of the same declaration (no RDF store is deployed).

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Play, Square } from 'lucide-react';

import { KpiStrip } from '@/components/KpiStrip';
import { PageHeader } from '@/components/PageHeader';
import { RuleDetail, violationText } from '@/components/rules/RuleDetail';
import {
  RULE_KIND_KO, failureOf, fmtEpoch, isAbort, listRules, runRules,
  type Rule, type RuleKind, type RuleResult, type RuleRun, type RuleStatus,
} from '@/lib/definitions-client';
import { useLatestRequest } from '@/lib/use-latest-request';

const KINDS = Object.keys(RULE_KIND_KO) as RuleKind[];

const KIND_HINT: Record<RuleKind, string> = {
  range: '관계의 양 끝이 선언된 클래스인지',
  cardinality: '한 노드가 가져야 하는 관계의 개수',
  schema: '그래프의 레이블과 관계 유형이 모두 선언된 것인지',
  custom: '선언만으로 표현하지 못하는 업무 규칙',
};

const STATUS: Record<RuleStatus, { label: string; badge: string }> = {
  fail: { label: '위반', badge: 'badge badge-bad' },
  warn: { label: '경고', badge: 'badge badge-warn' },
  error: { label: '오류', badge: 'badge badge-bad' },
  skipped: { label: '건너뜀', badge: 'badge' },
  pass: { label: '통과', badge: 'badge badge-ok' },
};
/** What needs attention first. */
const STATUS_ORDER: readonly RuleStatus[] = ['fail', 'warn', 'error', 'skipped', 'pass'];

/** Where the shown result came from. `cached`: the list response carried the
 *  last run this API task remembers (10 minutes). */
type RunSource = 'cached' | 'fresh';

export default function RulesPage() {
  const [rules, setRules] = useState<Rule[] | null>(null);
  const [run, setRun] = useState<RuleRun | null>(null);
  const [source, setSource] = useState<RunSource | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [runError, setRunError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [kind, setKind] = useState<RuleKind | 'all'>('all');
  const [status, setStatus] = useState<RuleStatus | 'all'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const begin = useLatestRequest();
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(true);
  // A run started on this page is newer than the cached one a slow list load brings.
  const ranHere = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);

  const load = useCallback(async () => {
    const isLatest = begin();
    setLoading(true);
    setLoadError(null);
    try {
      const body = await listRules();
      if (!isLatest()) return;
      setRules(body.rules);
      if (!ranHere.current && body.last_run) {
        setRun(body.last_run);
        setSource('cached');
      }
    } catch (e) {
      if (isLatest()) setLoadError(failureOf(e).message);
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [begin]);

  useEffect(() => { load(); }, [load]);

  async function execute() {
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setRunning(true);
    setRunError(null);
    setStopped(false);
    try {
      const result = await runRules(ac.signal);
      if (!alive.current || controller.current !== ac) return;
      ranHere.current = true;
      setRun(result);
      setSource('fresh');
      // A filter on a status the new run does not have would show an empty list.
      setStatus((s) => (s !== 'all' && result[s] === 0 ? 'all' : s));
    } catch (e) {
      if (!alive.current || controller.current !== ac) return;
      if (isAbort(e)) setStopped(true);
      else setRunError(failureOf(e).message);
    } finally {
      if (alive.current && controller.current === ac) {
        controller.current = null;
        setRunning(false);
      }
    }
  }

  const resultById = useMemo(() => {
    const map = new Map<string, RuleResult>();
    for (const r of run?.results ?? []) map.set(r.rule_id, r);
    return map;
  }, [run]);

  const kindCount = useMemo(() => {
    const count: Record<RuleKind, number> = { range: 0, cardinality: 0, schema: 0, custom: 0 };
    for (const r of rules ?? []) count[r.kind] += 1;
    return count;
  }, [rules]);

  const visible = useMemo(() => {
    const rows = (rules ?? []).filter((r) => {
      if (kind !== 'all' && r.kind !== kind) return false;
      if (status !== 'all' && resultById.get(r.id)?.status !== status) return false;
      return true;
    });
    if (!run) return rows;
    // By what needs attention; the declared order within a status (the sort is stable).
    const rank = (r: Rule) => {
      const s = resultById.get(r.id)?.status;
      return s ? STATUS_ORDER.indexOf(s) : STATUS_ORDER.length;
    };
    return [...rows].sort((a, b) => rank(a) - rank(b));
  }, [rules, kind, status, run, resultById]);

  const unavailable = run?.graph === 'unavailable';

  const kpis = run
    ? [
        { label: '전체 규칙', value: String(run.total) },
        { label: '통과', value: String(run.pass), delta: '어긴 행이 없는 규칙' },
        { label: '위반', value: String(run.fail), delta: '필수 규칙을 어긴 규칙' },
        { label: '경고', value: String(run.warn), delta: '권고 규칙을 어긴 규칙' },
        { label: '건너뜀', value: String(run.skipped), delta: '실행하지 않은 규칙' },
        { label: '오류', value: String(run.error), delta: '질의가 실패한 규칙' },
      ]
    : [];

  const meta = rules === null
    ? 'ontology/rules.py에 선언한 규칙을 openCypher, SPARQL, SHACL 세 형태로 표현'
    : `규칙 ${rules.length}개 (${KINDS.map((k) => `${RULE_KIND_KO[k]} ${kindCount[k]}`).join(', ')}), 실행은 openCypher`;

  return (
    <>
      <PageHeader title="온톨로지 규칙" meta={meta} />

      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-5 px-6 py-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <p className="min-w-0 max-w-4xl flex-1 basis-96 text-sm leading-6 text-ink-400">
            규칙은 <span className="font-mono text-xs text-ink-100">ontology/rules.py</span>에 한 번 선언하고 세 형태로
            보여 줍니다. 실행하는 것은 openCypher뿐이며 Neptune에 읽기 전용으로 질의합니다. SPARQL과 SHACL은 같은
            선언을 옮겨 적은 표현이고, 배포된 RDF 저장소가 없어 실행하지 않습니다.
          </p>
          <div className="shrink-0">
            {running ? (
              <button key="stop" type="button" onClick={() => controller.current?.abort()} className="btn btn-secondary">
                <Square strokeWidth={1.5} aria-hidden /> 중단
              </button>
            ) : (
              <button key="run" type="button" onClick={execute} disabled={rules === null} className="btn btn-primary">
                <Play strokeWidth={1.5} aria-hidden /> 규칙 실행
              </button>
            )}
          </div>
        </div>

        {loadError && (
          <div role="alert" className="notice notice-bad flex items-center gap-3">
            <span className="min-w-0 flex-1 break-words">규칙 목록을 불러오지 못했습니다. {loadError}</span>
            <button type="button" onClick={load} className="btn btn-sm btn-secondary shrink-0">다시 시도</button>
          </div>
        )}
        {runError && (
          <div role="alert" className="notice notice-bad flex items-center gap-3">
            <span className="min-w-0 flex-1 break-words">규칙을 실행하지 못했습니다. {runError}</span>
            <button type="button" onClick={execute} className="btn btn-sm btn-secondary shrink-0">다시 시도</button>
          </div>
        )}

        {loading && rules === null && (
          <p className="flex items-center gap-2 text-sm text-ink-500">
            <span className="live-dot" aria-hidden /> 규칙을 불러오는 중
          </p>
        )}
        {running && (
          <p className="flex items-center gap-2 text-sm text-ink-500" role="status">
            <span className="live-dot" aria-hidden /> 규칙 {rules?.length ?? 0}개를 그래프에 질의하는 중
          </p>
        )}
        {stopped && !running && (
          <p className="notice" role="status">
            실행을 중단했습니다{run ? '. 아래는 이전 실행의 결과입니다' : ''}
          </p>
        )}

        {run && (
          <section className="space-y-3" aria-label="실행 결과 요약">
            <p className="font-mono text-2xs text-ink-500">
              {unavailable ? '그래프 연결 실패' : '대상 Neptune'}, {fmtEpoch(run.ran_at)} UTC 실행
              {source === 'cached' && '. 이 API 작업(task)이 최근 10분 안에 실행해 기억하고 있는 결과입니다'}
            </p>
            {unavailable && (
              <div role="status" className="notice notice-warn">
                그래프에 연결하지 못해 규칙을 하나도 검사하지 않았습니다. {run.skipped}개를 모두 건너뛴 것이며 위반이
                없다는 뜻이 아닙니다.
              </div>
            )}
            <KpiStrip kpis={kpis} />
          </section>
        )}

        {rules !== null && !run && !running && (
          <p className="notice">
            아직 실행하지 않았습니다. 「규칙 실행」을 누르면 규칙 {rules.length}개를 그래프에 질의하고 어긴 행을 셉니다
          </p>
        )}

        {rules !== null && (
          <section className="space-y-3" aria-label="규칙 목록">
            <div className="flex flex-wrap items-center gap-3">
              <div className="seg" role="group" aria-label="규칙 종류">
                <button type="button" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>
                  전체 {rules.length}
                </button>
                {KINDS.map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={kind === k}
                    title={KIND_HINT[k]}
                    onClick={() => setKind(k)}
                  >
                    {RULE_KIND_KO[k]} {kindCount[k]}
                  </button>
                ))}
              </div>
              {run && (
                <div className="seg" role="group" aria-label="실행 결과">
                  <button type="button" aria-pressed={status === 'all'} onClick={() => setStatus('all')}>
                    모든 결과
                  </button>
                  {STATUS_ORDER.map((s) => (
                    <button key={s} type="button" aria-pressed={status === s} onClick={() => setStatus(s)}>
                      {STATUS[s].label} {run[s]}
                    </button>
                  ))}
                </div>
              )}
              <span className="font-mono text-2xs text-ink-500">
                {rules.length}개 중 {visible.length}개 표시
              </span>
            </div>

            <div className="card overflow-x-auto">
              <table className="table" aria-label="온톨로지 규칙">
                <thead>
                  <tr>
                    <th scope="col">규칙</th>
                    <th scope="col" className="w-28">종류</th>
                    <th scope="col" className="w-16">수준</th>
                    <th scope="col" className="w-20">결과</th>
                    <th scope="col" className="num w-24">어긴 행</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-ink-500">조건에 맞는 규칙이 없습니다</td>
                    </tr>
                  )}
                  {visible.map((r) => {
                    const result = resultById.get(r.id);
                    const expanded = open === r.id;
                    const counted = result && (result.status === 'pass' || result.status === 'fail' || result.status === 'warn');
                    return (
                      <Fragment key={r.id}>
                        <tr className="is-row" aria-selected={expanded}>
                          <td>
                            <button
                              type="button"
                              aria-expanded={expanded}
                              onClick={() => setOpen(expanded ? null : r.id)}
                              className="flex w-full items-start gap-2 text-left"
                            >
                              {expanded
                                ? <ChevronDown strokeWidth={1.5} aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-ink-500" />
                                : <ChevronRight strokeWidth={1.5} aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-ink-500" />}
                              <span className="min-w-0">
                                <span className="block text-sm leading-5 text-ink-100">{r.title}</span>
                                <span className="sku-tag mt-1">{r.id}</span>
                              </span>
                            </button>
                          </td>
                          <td><span className="tag" title={KIND_HINT[r.kind]}>{RULE_KIND_KO[r.kind]}</span></td>
                          <td className="text-ink-400">{r.severity === 'warning' ? '권고' : '필수'}</td>
                          <td>
                            {result
                              ? <span className={STATUS[result.status].badge}>{STATUS[result.status].label}</span>
                              : <span className="text-ink-500">-</span>}
                          </td>
                          <td className="num">{counted ? violationText(result) : '-'}</td>
                        </tr>
                        {expanded && (
                          <tr>
                            <td colSpan={5} className="bg-ink-950 p-0">
                              <RuleDetail rule={r} result={result} />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}
      </div>
    </>
  );
}
