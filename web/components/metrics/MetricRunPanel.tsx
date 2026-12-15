'use client';

// Runs one stored metric: an input per declared parameter, then the rows the
// graph returned. A run that could not ask the graph says so; it never shows an
// empty table that reads as zero.

import { useEffect, useRef, useState } from 'react';
import { Play, Square } from 'lucide-react';

import { ProblemList } from '@/components/OntologyCheck';
import {
  columnsOf, failureOf, isAbort, runMetric, toScalar,
  type Failure, type Metric, type MetricParam, type MetricRun, type Scalar,
} from '@/lib/definitions-client';
import { PARAM_TYPE_KO, PARAM_VALUE_MAX, scalarText } from './metric-draft';
import { RowsTable } from './RowsTable';

function hintOf(p: MetricParam): string {
  const parts: string[] = [PARAM_TYPE_KO[p.type], p.required ? '필수' : '선택'];
  if (p.default !== null && p.default !== undefined) parts.push(`비우면 기본값 ${p.default}`);
  if (p.example !== null && p.example !== undefined) parts.push(`예시 ${p.example}`);
  return parts.join(', ');
}

function boundText(params: Record<string, Scalar>): string {
  const pairs = Object.entries(params).map(([k, v]) => `${k}=${v}`);
  return pairs.length > 0 ? pairs.join(', ') : '매개변수 없음';
}

function RunResult({ run, onRetry }: { run: MetricRun; onRetry: () => void }) {
  if (run.status === 'graph_unavailable') {
    return (
      <div role="status" className="notice notice-warn flex items-center gap-3">
        <span className="min-w-0 flex-1">
          그래프에 연결하지 못해 값을 계산하지 않았습니다. 결과가 0이라는 뜻이 아니며 계산한 값이 없습니다
        </span>
        <button type="button" onClick={onRetry} className="btn btn-sm btn-secondary shrink-0">다시 시도</button>
      </div>
    );
  }
  if (run.status === 'query_error') {
    return (
      <div role="alert" className="notice notice-bad flex items-center gap-3">
        <span className="min-w-0 flex-1 break-words">
          그래프가 이 질의를 실행하지 못했습니다{run.error ? `. ${run.error}` : ''}
        </span>
        <button type="button" onClick={onRetry} className="btn btn-sm btn-secondary shrink-0">다시 시도</button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-2xs text-ink-500">
        <span className="text-ink-100">{run.row_count}행</span>
        {run.unit && <span>단위 {run.unit}</span>}
        {typeof run.latency_ms === 'number' && <span>{run.latency_ms} ms</span>}
        <span>정의 v{run.version}</span>
        <span>{boundText(run.params)}</span>
        {run.truncated && <span className="badge badge-warn">행 수 상한에서 잘림</span>}
      </div>
      {run.rows.length === 0 ? (
        <p className="notice">조건에 맞는 행이 없습니다. 그래프가 0행을 돌려주었습니다</p>
      ) : (
        <RowsTable
          columns={run.columns.length > 0 ? run.columns : columnsOf(run.rows)}
          rows={run.rows}
          label={`${run.name} 실행 결과`}
        />
      )}
    </div>
  );
}

export function MetricRunPanel({ metric }: { metric: Metric }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(metric.params.map((p) => [p.name, scalarText(p.example ?? p.default)])),
  );
  const [run, setRun] = useState<MetricRun | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [running, setRunning] = useState(false);
  const [stopped, setStopped] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      controller.current?.abort();
    };
  }, []);

  async function execute() {
    // A newer run replaces the one in flight.
    controller.current?.abort();
    const ac = new AbortController();
    controller.current = ac;
    setRunning(true);
    setFailure(null);
    setStopped(false);

    const params: Record<string, Scalar> = {};
    for (const p of metric.params) {
      const raw = (values[p.name] ?? '').trim();
      if (raw !== '') params[p.name] = toScalar(raw, p.type !== 'string');
    }
    try {
      const result = await runMetric(metric.id, params, ac.signal);
      if (!alive.current || controller.current !== ac) return;
      setRun(result);
    } catch (e) {
      if (!alive.current || controller.current !== ac) return;
      if (isAbort(e)) {
        setStopped(true);
      } else {
        setRun(null);
        setFailure(failureOf(e));
      }
    } finally {
      if (alive.current && controller.current === ac) {
        controller.current = null;
        setRunning(false);
      }
    }
  }

  return (
    <section className="card space-y-4 p-4" aria-label="지표 실행">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-sm font-medium text-ink-100">실행</h2>
        <p className="text-xs text-ink-500">
          저장된 정의 v{metric.version}을 Neptune에 읽기 전용으로 질의합니다. 값은 저장하지 않고 실행할 때마다 계산합니다
        </p>
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); execute(); }}
        className="flex flex-wrap items-start gap-3"
      >
        {metric.params.map((p) => (
          <label key={p.name} className="block w-64">
            <span className="label">
              <span className="font-mono text-ink-100">${p.name}</span>
              {p.description ? ` ${p.description}` : ''}
            </span>
            <input
              className="field mt-1 font-mono text-xs"
              value={values[p.name] ?? ''}
              maxLength={PARAM_VALUE_MAX}
              inputMode={p.type === 'string' ? 'text' : 'decimal'}
              onChange={(e) => setValues((v) => ({ ...v, [p.name]: e.target.value }))}
            />
            <span className="mt-1 block text-2xs text-ink-500">{hintOf(p)}</span>
          </label>
        ))}
        {metric.params.length === 0 && (
          <p className="flex h-9 items-center text-xs text-ink-500">매개변수 없이 실행하는 지표입니다</p>
        )}
        {/* Aligned with the inputs, which sit one label line below the top. */}
        <div className={metric.params.length > 0 ? 'pt-5' : ''}>
          {running ? (
            <button key="stop" type="button" onClick={() => controller.current?.abort()} className="btn btn-secondary">
              <Square strokeWidth={1.5} aria-hidden /> 중단
            </button>
          ) : (
            <button key="run" type="submit" className="btn btn-primary">
              <Play strokeWidth={1.5} aria-hidden /> 실행
            </button>
          )}
        </div>
      </form>

      {running && (
        <p className="flex items-center gap-2 text-xs text-ink-500" role="status">
          <span className="live-dot" aria-hidden /> 그래프에 질의하는 중
        </p>
      )}
      {stopped && !running && (
        <p className="notice" role="status">
          실행을 중단했습니다{run ? '. 아래는 이전 실행의 결과입니다' : ''}
        </p>
      )}
      {failure && failure.problems.length > 0 && (
        <ProblemList title="매개변수 값을 확인하세요" problems={failure.problems} />
      )}
      {failure && failure.problems.length === 0 && (
        <div role="alert" className="notice notice-bad flex items-center gap-3">
          <span className="min-w-0 flex-1 break-words">지표를 실행하지 못했습니다. {failure.message}</span>
          <button type="button" onClick={execute} className="btn btn-sm btn-secondary shrink-0">다시 시도</button>
        </div>
      )}
      {run && <RunResult run={run} onRetry={execute} />}
    </section>
  );
}
