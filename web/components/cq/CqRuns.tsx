'use client';

// The verification history of one question, newest first. The API keeps 20
// runs; the list opens on the latest few. Only the latest run shows its sample
// rows.

import { useState } from 'react';

import { RunBadge, STAGE_KO, SampleTable } from '@/components/cq/parts';
import { fmtTime, type CqRun } from '@/lib/definitions-client';

const RUNS_SHOWN = 3;

export function CqRuns({ runs }: { runs: CqRun[] }) {
  const [all, setAll] = useState(false);
  if (runs.length === 0) {
    return (
      <p className="text-xs text-ink-500">
        저장된 질의로 검증한 이력이 없습니다. 질의, 매개변수, 기대 결과를 바꿔 저장하면 이전 이력은 지워집니다
      </p>
    );
  }
  return (
    <>
      <ul className="space-y-2" aria-label="검증 이력">
        {(all ? runs : runs.slice(0, RUNS_SHOWN)).map((r, i) => {
          const sample = r.sample ?? [];
          return (
            <li key={`${r.at}-${i}`} className="rounded-md border border-ink-700 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <RunBadge run={r} />
                {r.stage && <span className="tag font-sans">{STAGE_KO[r.stage]}</span>}
                <span className="font-mono text-2xs text-ink-500">
                  {fmtTime(r.at)} UTC, {r.by}
                  {typeof r.row_count === 'number' ? `, ${r.row_count}행` : ''}
                  {typeof r.latency_ms === 'number' ? `, ${r.latency_ms}ms` : ''}
                </span>
              </div>
              {r.detail && <p className="mt-1.5 break-words text-xs leading-5 text-ink-400">{r.detail}</p>}
              {/* Nothing was concluded: say so, so a grey badge is not read as a pass. */}
              {r.status === 'skipped' && (
                <p className="mt-1 text-xs leading-5 text-ink-500">결과를 확인하지 못했으므로 통과가 아닙니다</p>
              )}
              {i === 0 && sample.length > 0 && (
                <div className="mt-2 space-y-1">
                  <div className="label">결과의 처음 {sample.length}행</div>
                  <SampleTable rows={sample} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {runs.length > RUNS_SHOWN && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAll((v) => !v)}>
          {all ? `최근 ${RUNS_SHOWN}건만 보기` : `이전 검증 ${runs.length - RUNS_SHOWN}건 더 보기`}
        </button>
      )}
    </>
  );
}
