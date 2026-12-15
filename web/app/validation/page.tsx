'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Check, RotateCw, X, type LucideIcon } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { fmtInt, fmtPct } from '@/lib/format';
import { useLatestRequest } from '@/lib/use-latest-request';

type Severity = 'ok' | 'warn' | 'error';

// The only colour on the page: the outcome of a check.
const SEVERITY: Record<Severity, { label: string; badge: string; icon: LucideIcon }> = {
  ok:    { label: '통과', badge: 'badge badge-ok',   icon: Check },
  warn:  { label: '경고', badge: 'badge badge-warn', icon: AlertTriangle },
  error: { label: '오류', badge: 'badge badge-bad',  icon: X },
};

/** The API types severity as an open string; anything unknown reads as a warning. */
function severityOf(value: string): Severity {
  return value === 'ok' || value === 'error' ? value : 'warn';
}

export default function ValidationPage() {
  const [data, setData] = useState<api.ValidationResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const begin = useLatestRequest();

  // A re-check keeps the previous report on screen until the new one arrives.
  const load = useCallback(async () => {
    const isLatest = begin();
    setLoading(true);
    setError(null);
    try {
      const report = await api.ontologyValidation();
      if (isLatest()) setData(report);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [begin]);

  useEffect(() => { load(); }, [load]);

  const checks = data?.checks ?? [];
  const tally = (s: Severity) => checks.filter((c) => severityOf(c.severity) === s).length;

  return (
    <>
      <PageHeader
        title="검증 리포트"
        meta="Neptune 그래프와 매핑 파일의 정합성 검사, INCI, FoodOn, GS1 GPC와 식약처, 채널 적재"
      >
        <button type="button" onClick={load} disabled={loading} className="btn btn-sm btn-secondary">
          <RotateCw strokeWidth={1.5} aria-hidden /> {loading ? '검사 중' : '다시 검사'}
        </button>
      </PageHeader>

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">검증하지 못했습니다. {error}</span>
            <button type="button" onClick={load} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        {loading && !data && (
          <p className="flex items-center gap-2 text-sm text-ink-500">
            <span className="live-dot" aria-hidden /> 그래프와 매핑 파일을 대조하는 중
          </p>
        )}

        {data && checks.length === 0 && <p className="notice">실행된 검사가 없습니다</p>}

        {checks.length > 0 && (
          <section>
            <div className="mb-3 flex items-baseline gap-2">
              <h2 className="label">검사 결과</h2>
              <span className="font-mono text-2xs text-ink-500 tabular-nums">
                {checks.length}건, 통과 {tally('ok')}, 경고 {tally('warn')}, 오류 {tally('error')}
              </span>
            </div>

            <ul className="flex flex-col gap-3">
              {checks.map((c) => {
                const sev = SEVERITY[severityOf(c.severity)];
                const Icon = sev.icon;
                // Nothing to check is not full coverage: the API flags it as a
                // warning, so the bar stays empty instead of reading 100%.
                const ratio = c.expected > 0 ? c.covered / c.expected : 0;
                return (
                  <li key={c.name} className="card p-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-medium text-ink-100">{c.name}</h3>
                      <span className="tag">{c.standard}</span>
                      <span className={`${sev.badge} ml-auto`}>
                        <Icon className="h-3 w-3" strokeWidth={1.5} aria-hidden />
                        {sev.label}
                      </span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-ink-400">{c.note}</p>

                    <div className="mt-3 flex items-center gap-3">
                      <div
                        className="meter flex-1"
                        role="progressbar"
                        aria-label={`${c.name} 커버리지`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(ratio * 100)}
                      >
                        <span style={{ width: `${ratio * 100}%` }} />
                      </div>
                      {/* Fixed width, so every bar ends on the same line. */}
                      <div className="w-44 shrink-0 whitespace-nowrap text-right font-mono text-xs text-ink-200 tabular-nums">
                        {c.expected > 0
                          ? `${fmtInt(c.covered)} / ${fmtInt(c.expected)} (${fmtPct(ratio)})`
                          : '검사 대상 없음'}
                      </div>
                    </div>

                    {c.missing.length > 0 && (
                      <details className="mt-3">
                        <summary className="cursor-pointer text-xs text-ink-400 transition-colors hover:text-ink-100">
                          매핑이 없는 ID 예시 {c.missing.length}개
                        </summary>
                        <ul className="mt-2 flex max-h-48 flex-wrap gap-2 overflow-y-auto">
                          {c.missing.map((m) => (
                            <li key={m} className="sku-tag" title={m}>{m}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </>
  );
}
