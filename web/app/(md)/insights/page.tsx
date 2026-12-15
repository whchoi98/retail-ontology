'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Square } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { MarkdownView } from '@/components/MarkdownView';
import { fmtInt } from '@/lib/format';
import { INSIGHTS_QUESTION_MAX } from '@/lib/input-limits';

const SAMPLES = [
  '지난 4주간 20대 여성에게 검색 빈도가 급증한 성분 Top10',
  '글루텐프리 카테고리 신상품 트렌드',
  '임산부 친화 제품 카테고리별 점유율',
  '시카 케어 라인 경쟁 브랜드 분석',
];

const PERIODS = [7, 28, 90];

// Names for the phases /api/insights/stream emits; an unknown phase shows its
// own name.
const PHASE_LABEL: Record<string, string> = {
  neptune: 'Neptune 트렌드 집계',
  bedrock: 'Sonnet 5.5 요약',
};

export default function InsightsPage() {
  const [q, setQ] = useState('');
  const [period, setPeriod] = useState(28);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<api.InsightsResponse | null>(null);
  const [phases, setPhases] = useState<api.InsightsPhase[]>([]);
  // Text streamed so far; the `result` event replaces it with the final answer.
  const [draft, setDraft] = useState('');
  const [stopped, setStopped] = useState(false);
  // What the current answer or error belongs to — the retry target.
  const [last, setLast] = useState<{ q: string; days: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Set by 「중단」: focus returns to the input once the submit button is back.
  const refocusRef = useRef(false);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    if (loading || !refocusRef.current) return;
    refocusRef.current = false;
    inputRef.current?.focus();
  }, [loading]);

  async function run(raw: string, days = period) {
    const query = raw.trim();
    if (!query) return;
    // A newer analysis replaces the one in flight: its stream is cancelled and
    // its late events can no longer overwrite this one's.
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setQ(query);
    setLast({ q: query, days });
    setLoading(true);
    setError(null);
    setResult(null);
    setPhases([]);
    setDraft('');
    setStopped(false);

    let finished = false;
    try {
      await api.insightsStream(
        { q: query, periodDays: days },
        (event) => {
          if (controller.signal.aborted) return;
          if (event.type === 'phase') {
            setPhases((p) => [...p, event.data]);
          } else if (event.type === 'delta') {
            setDraft((t) => t + event.data.text);
          } else if (event.type === 'result') {
            finished = true;
            setResult(event.data);
          }
        },
        controller.signal,
      );
      if (!controller.signal.aborted && !finished) setError('분석이 끝나기 전에 연결이 끊겼습니다');
    } catch (e) {
      if (controller.signal.aborted) return;
      setError(e instanceof Error ? e.message : '분석에 실패했습니다');
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setLoading(false);
      }
    }
  }

  /** 「중단」 — cancel the analysis in flight and keep the text that already arrived. */
  function stop() {
    if (!abortRef.current) return;
    abortRef.current.abort();
    abortRef.current = null;
    refocusRef.current = true;
    setLoading(false);
    setStopped(true);
  }

  const answer = result?.answer_ko ?? draft;
  const bars = result?.chart_spec.data ?? [];
  const maxValue = Math.max(...bars.map((d) => d.value), 1);
  const started = loading || stopped || Boolean(result) || Boolean(draft);

  return (
    <>
      <PageHeader
        code="C"
        title="MD 인사이트"
        meta="Neptune 트렌드별 연결 성분 집계, Sonnet 5.5 요약 스트리밍"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <form onSubmit={(e) => { e.preventDefault(); run(q); }} className="flex gap-2">
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            maxLength={INSIGHTS_QUESTION_MAX}
            placeholder="트렌드, 성분, 카테고리를 질문"
            aria-label="분석 질문"
            className="field min-w-0 flex-1"
          />
          <select
            value={period}
            onChange={(e) => setPeriod(Number(e.target.value))}
            aria-label="분석 기간"
            className="field w-32 shrink-0"
          >
            {PERIODS.map((d) => (
              <option key={d} value={d}>최근 {d}일</option>
            ))}
          </select>
          {/* Distinct keys: without them React reuses the one <button> and flips its
              type to "submit" inside the click, so 「중단」 would also submit the form. */}
          {loading ? (
            <button
              key="stop"
              type="button"
              onClick={stop}
              title="분석을 중단합니다. 지금까지 받은 내용은 남습니다"
              className="btn btn-danger"
            >
              <Square strokeWidth={1.5} aria-hidden /> 중단
            </button>
          ) : (
            <button key="run" type="submit" disabled={!q.trim()} className="btn btn-primary">
              분석
            </button>
          )}
        </form>

        <div className="flex flex-wrap gap-2">
          {SAMPLES.map((s) => (
            <button key={s} type="button" onClick={() => run(s)} className="chip chip-inline">
              {s}
            </button>
          ))}
        </div>

        {(loading || phases.length > 0) && (
          <ol className="flex flex-wrap items-center gap-2" aria-label="분석 단계">
            {phases.map((p, i) => {
              // Phases arrive as they start, so the last one is the one running.
              const live = loading && i === phases.length - 1;
              return (
                <li key={i} className="tag max-w-full" title={p.detail}>
                  {live
                    ? <span className="live-dot" aria-hidden />
                    : <Check className="h-3 w-3 shrink-0 text-ink-500" strokeWidth={1.5} aria-hidden />}
                  <span className="truncate">{PHASE_LABEL[p.name] ?? p.name}</span>
                </li>
              );
            })}
          </ol>
        )}

        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">분석하지 못했습니다. {error}</span>
            {last && (
              <button
                type="button"
                onClick={() => run(last.q, last.days)}
                className="btn btn-sm btn-secondary shrink-0"
              >
                다시 시도
              </button>
            )}
          </div>
        )}

        {!started && !error && (
          <p className="notice">
            질문을 입력하거나 예시를 누르면 트렌드 집계를 근거로 한 요약과 차트가 표시됩니다
          </p>
        )}

        {started && (
          <div className="grid gap-6 xl:grid-cols-2">
            <section className="min-w-0" aria-live="polite" aria-busy={loading}>
              <div className="mb-3 flex items-baseline gap-2">
                <h2 className="label">요약</h2>
                {last && (
                  <span className="font-mono text-2xs text-ink-500">최근 {last.days}일</span>
                )}
              </div>
              <div className="card p-5">
                {answer ? (
                  <MarkdownView text={answer} />
                ) : loading ? (
                  <p className="flex items-center gap-2 text-sm text-ink-500">
                    <span className="live-dot" aria-hidden /> 요약을 준비하고 있습니다
                  </p>
                ) : (
                  <p className="text-sm text-ink-500">받은 내용이 없습니다</p>
                )}
                {stopped && (
                  <div className="mt-3 flex items-center gap-2 text-xs text-ink-500">
                    <Square className="h-3 w-3 shrink-0" strokeWidth={1.5} aria-hidden />
                    중단됨
                  </div>
                )}
              </div>
            </section>

            <section className="min-w-0 xl:sticky xl:top-20 xl:self-start">
              <div className="mb-3 flex items-baseline gap-2">
                <h2 className="label">트렌드별 연결 성분 수</h2>
                {result && (
                  <span className="font-mono text-2xs text-ink-500">상위 {bars.length}개 트렌드</span>
                )}
              </div>
              {!result ? (
                <p className="notice">
                  {loading
                    ? '요약이 끝나면 차트가 표시됩니다'
                    : stopped
                      ? '분석을 중단해 차트를 만들지 않았습니다'
                      : '차트를 만들지 못했습니다'}
                </p>
              ) : bars.length === 0 ? (
                <p className="notice">집계된 트렌드가 없습니다</p>
              ) : (
                <ol className="card flex flex-col gap-3 p-5">
                  {bars.map((d, i) => (
                    <li key={`${d.label}-${i}`} className="flex items-center gap-3">
                      <span className="w-40 shrink-0 truncate text-xs text-ink-200" title={d.label}>
                        {d.label}
                      </span>
                      {/* The leading trend is the one bar that stands out. */}
                      <span className="meter h-2 flex-1">
                        <span
                          className={i === 0 ? 'bg-ink-100' : 'bg-ink-500'}
                          style={{ width: `${(d.value / maxValue) * 100}%` }}
                        />
                      </span>
                      <span className="w-8 shrink-0 text-right font-mono text-xs text-ink-200 tabular-nums">
                        {fmtInt(d.value)}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          </div>
        )}
      </div>
    </>
  );
}
