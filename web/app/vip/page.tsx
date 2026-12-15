'use client';

// Scenario M — VIP target builder.
//
// Five definitions of "VIP" on one data model (ADR-0008), one tab each:
//   opportunity    — our wallet share is low in a category the member spends a lot in
//   loyal          — our wallet share is high
//   whale          — tier = VIP and LTV above a floor (internal data only)
//   cross_category — buys one category from us, spends big elsewhere outside
//   trajectory     — external spend grew quarter over quarter, tier is not VIP
//
// Every tab filters by the active persona (spine or narrative id, ADR-0006).

import { useEffect, useRef, useState } from 'react';

import * as api from '@/lib/api-client';
import { KpiStrip } from '@/components/KpiStrip';
import { PageHeader } from '@/components/PageHeader';
import { fmtDecimal, fmtInt, fmtManwon, fmtPct, fmtWon } from '@/lib/format';
import { useActivePersona } from '@/lib/persona-context';
import { useLatestRequest } from '@/lib/use-latest-request';

type Axis = 'opportunity' | 'loyal' | 'whale' | 'cross_category' | 'trajectory';

// The five axes differ by name and position, not by colour.
const AXES: { id: Axis; label: string; en: string; desc: string }[] = [
  {
    id: 'opportunity', label: '기회 VIP', en: 'Opportunity',
    desc: '카테고리 지출 합계가 크지만 우리 점유율이 낮은 회원과 카테고리 조합입니다. 미점유 금액이 클수록 성장 여지가 큽니다.',
  },
  {
    id: 'loyal', label: '충성 VIP', en: 'Loyal',
    desc: '우리 점유율이 높은 회원과 카테고리 조합입니다. 지금의 매출을 유지해야 하는 방어 대상입니다.',
  },
  {
    id: 'whale', label: '내부 Whale', en: 'Whale',
    desc: '등급이 VIP이고 LTV가 기준 이상인 회원입니다. 내부 데이터만으로 정한 기존 VIP 정의입니다.',
  },
  {
    id: 'cross_category', label: '인접 카테고리', en: 'Cross-category',
    desc: '우리에게서 한 카테고리만 구매하면서, 거래가 없는 다른 카테고리에 외부 지출이 큰 회원입니다. 교차 판매 대상입니다.',
  },
  {
    id: 'trajectory', label: '잠재 VIP', en: 'Trajectory',
    desc: '외부 소비가 직전 분기보다 기준 배수 이상 늘어난 회원입니다. 이미 VIP 등급인 회원은 제외합니다.',
  },
];

/** Rows requested per axis. The API sums and averages over the rows it
 *  returns, so the figures above a table describe these rows only. */
const TOP_K = 50;

/** Slider drags reload after this pause instead of on every step. */
const RELOAD_DELAY_MS = 250;

export default function VipPage() {
  const { active } = useActivePersona();
  const [axis, setAxis] = useState<Axis>('opportunity');
  const current = AXES.find((a) => a.id === axis) ?? AXES[0];
  const tab: TabProps = { personaId: active?.id ?? null, personaLabel: active?.label };

  return (
    <>
      <PageHeader
        code="M"
        title="VIP 타깃 빌더"
        meta="Neptune openCypher, 회원별 IndustryCategory 지갑 점유율, 합성 외부 소비 패널 2025-Q4와 2026-Q1"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <div className="flex flex-col gap-3">
          <div className="seg max-w-full self-start overflow-x-auto" role="group" aria-label="VIP 정의">
            {AXES.map((a) => (
              <button key={a.id} type="button" aria-pressed={axis === a.id} onClick={() => setAxis(a.id)}>
                {a.label}
              </button>
            ))}
          </div>
          <p className="text-sm leading-6 text-ink-400">
            <span className="mr-2 font-mono text-2xs text-ink-500">{current.en}</span>
            {current.desc}
          </p>
        </div>

        {axis === 'opportunity' && <OpportunityTab {...tab} />}
        {axis === 'loyal' && <LoyalTab {...tab} />}
        {axis === 'whale' && <WhaleTab {...tab} />}
        {axis === 'cross_category' && <CrossCategoryTab {...tab} />}
        {axis === 'trajectory' && <TrajectoryTab {...tab} />}

        <p className="text-xs leading-5 text-ink-500">
          모든 값은 합성 데이터입니다. 외부 지출은 카드사와 마이데이터 패널을 가정해 만든 금액이고 2025-Q4와 2026-Q1 두 분기만 있습니다.
          기본 기준값은 이 합성 분포에 맞춘 값이며(ADR-0008), 같은 회원이 여러 정의에 함께 들어갈 수 있습니다.
        </p>
      </div>
    </>
  );
}

// ─── Loading ────────────────────────────────────────────────────────────────

type TabProps = { personaId: string | null; personaLabel?: string };

/** Load one axis. `key` names the request (persona + thresholds): a change
 *  reloads, and only the newest request may write its result. */
function useAxis<T>(key: string, fetcher: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const begin = useLatestRequest();
  // The fetcher closes over the thresholds; `key` is what the effect watches.
  const fetchRef = useRef(fetcher);
  fetchRef.current = fetcher;
  const loadedRef = useRef(false);

  useEffect(() => {
    const isLatest = begin();
    setLoading(true);
    setError(null);
    // The first load starts at once; later ones wait for the slider to rest.
    const timer = setTimeout(() => {
      fetchRef.current()
        .then((d) => {
          if (!isLatest()) return;
          loadedRef.current = true;
          setData(d);
        })
        .catch((e) => {
          if (!isLatest()) return;
          // Rows for other thresholds would read as the answer to these.
          setData(null);
          setError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => { if (isLatest()) setLoading(false); });
    }, loadedRef.current ? RELOAD_DELAY_MS : 0);
    return () => clearTimeout(timer);
  }, [key, attempt, begin]);

  return { data, loading, error, retry: () => setAttempt((n) => n + 1) };
}

// ─── Tabs ───────────────────────────────────────────────────────────────────

function OpportunityTab({ personaId, personaLabel }: TabProps) {
  const [shareCeiling, setShareCeiling] = useState(0.3);
  const [totalFloor, setTotalFloor] = useState(500_000);
  const { data, loading, error, retry } = useAxis(
    `${personaId}|${shareCeiling}|${totalFloor}`,
    () => api.vipOpportunity({
      persona: personaId, share_ceiling: shareCeiling, total_floor_krw: totalFloor, top_k: TOP_K,
    }),
  );
  const s = data?.summary;
  const topCount = data?.candidates.filter((c) => c.industry_id === s?.top_industry_id).length ?? 0;

  return (
    <>
      <Controls personaLabel={personaLabel}>
        <Slider
          label="점유율 상한" min={0.05} max={0.7} step={0.05}
          value={shareCeiling} onChange={setShareCeiling} format={(v) => fmtPct(v, 0)}
        />
        <Slider
          label="카테고리 지출 하한" min={100_000} max={3_000_000} step={100_000}
          value={totalFloor} onChange={setTotalFloor} format={fmtManwon}
        />
      </Controls>

      {s && (
        <KpiStrip kpis={[
          { label: '기회 후보', value: `${fmtInt(s.candidate_count)}건`, delta: `고유 회원 ${fmtInt(s.distinct_member_count)}명` },
          { label: '미점유 금액 합계', value: fmtManwon(s.sum_untapped_krw), delta: `평균 점유율 ${fmtPct(s.avg_our_share)}` },
          { label: '후보가 가장 많은 카테고리', value: s.top_industry_ko ?? '-', delta: topCount ? `후보 ${fmtInt(topCount)}건` : undefined },
          { label: '적용 기준', value: `점유율 ${fmtPct(s.share_ceiling, 0)} 이하`, delta: `카테고리 지출 ${fmtManwon(s.total_floor_krw)} 이상` },
        ]} />
      )}

      {error && <LoadError error={error} onRetry={retry} />}

      <CandidatesTable<api.OpportunityCandidate>
        title="기회 후보"
        order="카테고리 지출이 큰 순"
        loading={loading}
        failed={!!error}
        rows={data?.candidates ?? []}
        rowKey={(c) => `${c.member_id}|${c.industry_id}`}
        empty="이 기준에 맞는 후보가 없습니다. 점유율 상한을 올리거나 지출 하한을 내려 보세요."
        columns={[
          { key: 'name', header: '회원', render: (c) => <MemberCell name={c.name_ko} id={c.member_id} /> },
          { key: 'tier', header: '등급', render: (c) => <span className="tag">{c.tier}</span> },
          { key: 'cat', header: '카테고리', render: (c) => c.industry_ko },
          { key: 'our', header: '우리 매출', num: true, render: (c) => fmtWon(c.our_spend_krw) },
          { key: 'ext', header: '외부 지출', num: true, render: (c) => fmtWon(c.external_spend_krw) },
          { key: 'tot', header: '지출 합계', num: true, render: (c) => fmtWon(c.total_spend_krw) },
          { key: 'sh', header: '점유율', num: true, render: (c) => <ShareCell share={c.our_share} /> },
          { key: 'unt', header: '미점유 금액', num: true, strong: true, render: (c) => fmtWon(c.untapped_krw) },
          { key: 'ch', header: '이탈 위험', num: true, render: (c) => <ChurnCell risk={c.churn_risk} /> },
        ]}
      />
    </>
  );
}

function LoyalTab({ personaId, personaLabel }: TabProps) {
  const [shareFloor, setShareFloor] = useState(0.5);
  const [totalFloor, setTotalFloor] = useState(300_000);
  const { data, loading, error, retry } = useAxis(
    `${personaId}|${shareFloor}|${totalFloor}`,
    () => api.vipLoyal({
      persona: personaId, share_floor: shareFloor, total_floor_krw: totalFloor, top_k: TOP_K,
    }),
  );
  const s = data?.summary;

  return (
    <>
      <Controls personaLabel={personaLabel}>
        <Slider
          label="점유율 하한" min={0.3} max={0.95} step={0.05}
          value={shareFloor} onChange={setShareFloor} format={(v) => fmtPct(v, 0)}
        />
        <Slider
          label="카테고리 지출 하한" min={100_000} max={3_000_000} step={100_000}
          value={totalFloor} onChange={setTotalFloor} format={fmtManwon}
        />
      </Controls>

      {s && (
        <KpiStrip kpis={[
          { label: '충성 후보', value: `${fmtInt(s.candidate_count)}건`, delta: `고유 회원 ${fmtInt(s.distinct_member_count)}명` },
          { label: '우리 매출 합계', value: fmtManwon(s.sum_protected_krw), delta: `평균 점유율 ${fmtPct(s.avg_our_share)}` },
          { label: '적용 기준', value: `점유율 ${fmtPct(s.share_floor, 0)} 이상`, delta: `카테고리 지출 ${fmtManwon(s.total_floor_krw)} 이상` },
        ]} />
      )}

      {error && <LoadError error={error} onRetry={retry} />}

      <CandidatesTable<api.LoyalCandidate>
        title="충성 후보"
        order="우리 매출이 큰 순"
        loading={loading}
        failed={!!error}
        rows={data?.candidates ?? []}
        rowKey={(c) => `${c.member_id}|${c.industry_id}`}
        empty="이 기준에 맞는 후보가 없습니다. 점유율 하한이나 지출 하한을 내려 보세요."
        columns={[
          { key: 'name', header: '회원', render: (c) => <MemberCell name={c.name_ko} id={c.member_id} /> },
          { key: 'tier', header: '등급', render: (c) => <span className="tag">{c.tier}</span> },
          { key: 'cat', header: '카테고리', render: (c) => c.industry_ko },
          { key: 'our', header: '우리 매출', num: true, strong: true, render: (c) => fmtWon(c.our_spend_krw) },
          { key: 'ext', header: '외부 지출', num: true, render: (c) => fmtWon(c.external_spend_krw) },
          { key: 'tot', header: '지출 합계', num: true, render: (c) => fmtWon(c.total_spend_krw) },
          { key: 'sh', header: '점유율', num: true, render: (c) => <ShareCell share={c.our_share} /> },
          { key: 'ch', header: '이탈 위험', num: true, render: (c) => <ChurnCell risk={c.churn_risk} /> },
        ]}
      />
    </>
  );
}

function WhaleTab({ personaId, personaLabel }: TabProps) {
  const [ltvFloor, setLtvFloor] = useState(5_000_000);
  const { data, loading, error, retry } = useAxis(
    `${personaId}|${ltvFloor}`,
    () => api.vipWhale({ persona: personaId, ltv_floor_krw: ltvFloor, top_k: TOP_K }),
  );
  const s = data?.summary;

  return (
    <>
      <Controls personaLabel={personaLabel}>
        <Slider
          label="LTV 하한" min={3_000_000} max={20_000_000} step={500_000}
          value={ltvFloor} onChange={setLtvFloor} format={fmtManwon}
        />
      </Controls>

      {s && (
        <KpiStrip kpis={[
          { label: 'Whale 회원', value: `${fmtInt(s.candidate_count)}명`, delta: `VIP 등급, LTV ${fmtManwon(s.ltv_floor_krw)} 이상` },
          { label: 'LTV 합계', value: fmtManwon(s.sum_ltv_krw), delta: `최근 구매 평균 ${fmtDecimal(s.avg_recency_days, 1)}일 전` },
          { label: '이탈 위험 0.7 이상', value: `${fmtInt(s.high_risk_count)}명`, delta: '이탈 방지 우선 대상' },
        ]} />
      )}

      {error && <LoadError error={error} onRetry={retry} />}

      <CandidatesTable<api.WhaleCandidate>
        title="Whale 회원"
        order="LTV가 큰 순"
        loading={loading}
        failed={!!error}
        rows={data?.candidates ?? []}
        rowKey={(c) => c.member_id}
        empty="이 기준에 맞는 회원이 없습니다. LTV 하한을 내려 보세요."
        columns={[
          { key: 'name', header: '회원', render: (c) => <MemberCell name={c.name_ko} id={c.member_id} /> },
          { key: 'tier', header: '등급', render: (c) => <span className="tag">{c.tier}</span> },
          { key: 'ltv', header: 'LTV', num: true, strong: true, render: (c) => fmtWon(c.ltv_krw) },
          { key: 'mon', header: '누적 매출', num: true, render: (c) => fmtWon(c.monetary_krw) },
          { key: 'freq', header: '구매 횟수', num: true, render: (c) => `${fmtInt(c.frequency)}회` },
          { key: 'rec', header: '최근 구매', num: true, render: (c) => `${fmtInt(c.recency_days)}일 전` },
          { key: 'ch', header: '이탈 위험', num: true, render: (c) => <ChurnCell risk={c.churn_risk} /> },
        ]}
      />
    </>
  );
}

function CrossCategoryTab({ personaId, personaLabel }: TabProps) {
  const [externalFloor, setExternalFloor] = useState(500_000);
  const { data, loading, error, retry } = useAxis(
    `${personaId}|${externalFloor}`,
    () => api.vipCrossCategory({ persona: personaId, external_floor_krw: externalFloor, top_k: TOP_K }),
  );
  const s = data?.summary;

  return (
    <>
      <Controls personaLabel={personaLabel}>
        <Slider
          label="외부 지출 하한" min={200_000} max={3_000_000} step={100_000}
          value={externalFloor} onChange={setExternalFloor} format={fmtManwon}
        />
      </Controls>

      {s && (
        <KpiStrip kpis={[
          { label: '교차 판매 후보', value: `${fmtInt(s.candidate_count)}건`, delta: `고유 회원 ${fmtInt(s.distinct_member_count)}명` },
          { label: '외부 지출 합계', value: fmtManwon(s.sum_addressable_krw), delta: '우리와 거래가 없는 카테고리' },
          { label: '후보가 가장 많은 카테고리', value: s.top_target_industry_ko ?? '-' },
          { label: '적용 기준', value: `외부 지출 ${fmtManwon(s.external_floor_krw)} 이상`, delta: '내부 구매 카테고리가 1개인 회원' },
        ]} />
      )}

      {error && <LoadError error={error} onRetry={retry} />}

      <CandidatesTable<api.CrossCategoryCandidate>
        title="교차 판매 후보"
        order="외부 지출이 큰 순"
        loading={loading}
        failed={!!error}
        rows={data?.candidates ?? []}
        rowKey={(c) => `${c.member_id}|${c.target_industry_id}`}
        empty="이 기준에 맞는 후보가 없습니다. 외부 지출 하한을 내려 보세요."
        columns={[
          { key: 'name', header: '회원', render: (c) => <MemberCell name={c.name_ko} id={c.member_id} /> },
          { key: 'tier', header: '등급', render: (c) => <span className="tag">{c.tier}</span> },
          { key: 'have', header: '구매 중인 카테고리', render: (c) => <span className="text-ink-400">{c.internal_industry_ko ?? '-'}</span> },
          { key: 'tgt', header: '거래 없는 외부 카테고리', render: (c) => c.target_industry_ko },
          { key: 'ext', header: '외부 지출', num: true, strong: true, render: (c) => fmtWon(c.external_spend_krw) },
          { key: 'ch', header: '이탈 위험', num: true, render: (c) => <ChurnCell risk={c.churn_risk} /> },
        ]}
      />
    </>
  );
}

function TrajectoryTab({ personaId, personaLabel }: TabProps) {
  const [growthFloor, setGrowthFloor] = useState(1.2);
  const { data, loading, error, retry } = useAxis(
    `${personaId}|${growthFloor}`,
    () => api.vipTrajectory({
      persona: personaId, growth_floor: growthFloor, exclude_tier_vip: true, top_k: TOP_K,
    }),
  );
  const s = data?.summary;

  return (
    <>
      <Controls personaLabel={personaLabel}>
        <Slider
          label="성장률 하한" min={1.05} max={2.5} step={0.05}
          value={growthFloor} onChange={setGrowthFloor} format={fmtGrowth}
        />
      </Controls>

      {s && (
        <KpiStrip kpis={[
          { label: '잠재 VIP 후보', value: `${fmtInt(s.candidate_count)}건`, delta: `고유 회원 ${fmtInt(s.distinct_member_count)}명` },
          { label: '평균 성장률', value: fmtGrowth(s.avg_growth_ratio), delta: `2025-Q4 대비 2026-Q1, ${fmtGrowth(s.growth_floor)} 이상만 집계` },
          { label: '후보가 가장 많은 카테고리', value: s.top_industry_ko ?? '-' },
        ]} />
      )}

      {error && <LoadError error={error} onRetry={retry} />}

      <CandidatesTable<api.TrajectoryCandidate>
        title="잠재 VIP 후보"
        order="성장률이 큰 순"
        loading={loading}
        failed={!!error}
        rows={data?.candidates ?? []}
        rowKey={(c) => `${c.member_id}|${c.industry_id}`}
        empty="이 기준에 맞는 후보가 없습니다. 성장률 하한을 내려 보세요."
        columns={[
          { key: 'name', header: '회원', render: (c) => <MemberCell name={c.name_ko} id={c.member_id} /> },
          { key: 'tier', header: '등급', render: (c) => <span className="tag">{c.tier}</span> },
          { key: 'cat', header: '카테고리', render: (c) => c.industry_ko },
          { key: 'q0', header: '2025-Q4 외부 지출', num: true, render: (c) => fmtWon(c.q0_amount_krw) },
          { key: 'q1', header: '2026-Q1 외부 지출', num: true, render: (c) => fmtWon(c.q1_amount_krw) },
          { key: 'g', header: '성장률', num: true, strong: true, render: (c) => fmtGrowth(c.growth_ratio) },
          { key: 'ch', header: '이탈 위험', num: true, render: (c) => <ChurnCell risk={c.churn_risk} /> },
        ]}
      />
    </>
  );
}

// ─── Shared pieces ──────────────────────────────────────────────────────────

/** A quarter-over-quarter ratio: 1.35배. */
function fmtGrowth(ratio: number): string {
  return `${fmtDecimal(ratio, 2)}배`;
}

function Controls({ personaLabel, children }: { personaLabel?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
      {children}
      {personaLabel && <span className="text-xs text-ink-500">{personaLabel} 페르소나 회원만 집계</span>}
    </div>
  );
}

function Slider({
  label, min, max, step, value, onChange, format,
}: {
  label: string; min: number; max: number; step: number;
  value: number; onChange: (v: number) => void; format: (v: number) => string;
}) {
  return (
    <label className="flex items-center gap-3 text-xs text-ink-400">
      <span>{label}</span>
      <input
        type="range" min={min} max={max} step={step} value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        aria-valuetext={format(value)}
        className="w-36 accent-ink-100"
      />
      <span className="w-16 text-right font-mono text-ink-100 tabular-nums">{format(value)}</span>
    </label>
  );
}

function LoadError({ error, onRetry }: { error: string; onRetry: () => void }) {
  return (
    <div className="notice notice-bad flex items-center gap-3" role="alert">
      <span className="min-w-0 flex-1 break-words">후보를 불러오지 못했습니다. {error}</span>
      <button type="button" onClick={onRetry} className="btn btn-sm btn-secondary shrink-0">
        다시 시도
      </button>
    </div>
  );
}

function MemberCell({ name, id }: { name: string; id: string }) {
  return (
    <div className="flex items-center gap-2 whitespace-nowrap">
      <span>{name}</span>
      <span className="sku-tag">{id}</span>
    </div>
  );
}

/** Our wallet share: the bar is the share, on the same scale in every row. */
function ShareCell({ share }: { share: number }) {
  const width = Math.min(100, Math.max(0, share * 100));
  return (
    <div className="flex items-center justify-end gap-2">
      <div className="meter w-12" aria-hidden>
        <span style={{ width: `${width}%` }} />
      </div>
      <span className="w-12 text-ink-300">{fmtPct(share)}</span>
    </div>
  );
}

/** Churn risk 0..1. Only an elevated risk takes a colour. */
function ChurnCell({ risk }: { risk: number }) {
  const tone = risk >= 0.7 ? 'text-bad' : risk >= 0.4 ? 'text-warn' : 'text-ink-300';
  return <span className={tone}>{fmtDecimal(risk, 2)}</span>;
}

type Column<T> = {
  key: string;
  header: string;
  /** Right-aligned, monospaced figures. */
  num?: boolean;
  /** The one column the table is sorted or read by. */
  strong?: boolean;
  render: (row: T) => React.ReactNode;
};

function CandidatesTable<T>({
  title, order, loading, failed, rows, rowKey, columns, empty,
}: {
  title: string;
  /** How the rows are ordered, as the API sorts them. */
  order: string;
  loading: boolean;
  failed: boolean;
  rows: T[];
  rowKey: (row: T) => string;
  columns: Column<T>[];
  empty: string;
}) {
  const capped = rows.length >= TOP_K;
  return (
    <section className="card overflow-hidden">
      <div className="flex h-10 items-center gap-2 border-b border-ink-700 px-4">
        <h2 className="label">{title}</h2>
        <span className="font-mono text-2xs text-ink-500">
          {fmtInt(rows.length)}건, {order}{capped ? `, 상위 ${TOP_K}건까지만 집계` : ''}
        </span>
        {loading && (
          <span className="ml-auto flex items-center gap-2 text-xs text-ink-400">
            <span className="live-dot" aria-hidden /> 불러오는 중
          </span>
        )}
      </div>
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col.key} className={col.num ? 'num' : undefined}>{col.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={rowKey(row)} className="is-row">
                {columns.map((col) => (
                  <td key={col.key} className={col.num ? 'num tabular-nums' : undefined}>
                    {col.num && !col.strong
                      ? <span className="text-ink-300">{col.render(row)}</span>
                      : col.strong
                        ? <span className="font-medium">{col.render(row)}</span>
                        : col.render(row)}
                  </td>
                ))}
              </tr>
            ))}
            {rows.length === 0 && !loading && !failed && (
              <tr>
                <td colSpan={columns.length}>
                  {/* Padding on a wrapper: `.table td` sets its own. */}
                  <div className="py-6 text-center text-ink-500">{empty}</div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
