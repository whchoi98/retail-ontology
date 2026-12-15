'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import * as api from '@/lib/api-client';
import { KpiStrip } from '@/components/KpiStrip';
import { PageHeader } from '@/components/PageHeader';
import { KoreaMapView, ScaleLegend, type RegionFill } from '@/components/map/KoreaMapView';
import { fmtDecimal, fmtInt, fmtManwon } from '@/lib/format';
import { useActivePersona } from '@/lib/persona-context';
import { useLatestRequest } from '@/lib/use-latest-request';

type Tab = 'dashboard' | 'map';

const TABS: { id: Tab; label: string }[] = [
  { id: 'dashboard', label: '대시보드' },
  { id: 'map', label: '지도' },
];

const DOMAIN_LABEL: Record<string, string> = { beauty: '뷰티', grocery: '식품' };

// Fallbacks for the two thresholds until the map response (which carries
// them) has loaded: api/routers/tier_up.py CANDIDATE_LTV_FLOOR and the Gold
// threshold.
const CANDIDATE_LTV_FLOOR = 1_500_000;
const GOLD_THRESHOLD = 2_000_000;

// The map keeps its place under the KPI row and the tab switch on a laptop
// screen, and stops growing on a tall one.
const MAP_HEIGHT = 'max(480px, min(760px, calc(100vh - 24rem)))';

function fmtLift(lift: number): string {
  return `${fmtDecimal(lift)}배`;
}

/** A lift of 2 or more reads as a signal; the rest stay quiet. */
function liftClass(lift: number): string {
  return lift >= 2 ? 'text-ink-100' : 'text-ink-400';
}

/** Colour only where the score is a risk: high is bad, middle is a warning. */
function riskClass(risk: number): string {
  if (risk >= 0.7) return 'text-bad';
  if (risk >= 0.4) return 'text-warn';
  return 'text-ink-300';
}

/** Width of a lift bar, relative to the largest lift in its list. */
function barWidth(lift: number, max: number): string {
  if (max <= 0) return '0%';
  return `${Math.min(100, (lift / max) * 100).toFixed(1)}%`;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : '요청에 실패했습니다';
}

export default function TierUpPage() {
  const { active } = useActivePersona();
  const personaId = active?.id ?? null;
  const [tab, setTab] = useState<Tab>('dashboard');

  const [data, setData] = useState<api.TierUpDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [mapData, setMapData] = useState<api.TierUpMapResponse | null>(null);
  const [mapLoading, setMapLoading] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);

  // One token per kind of request, so a map reload never cancels the dashboard load.
  const beginDashboard = useLatestRequest();
  const beginMap = useLatestRequest();

  const loadDashboard = useCallback(async () => {
    const isLatest = beginDashboard();
    setLoading(true);
    setError(null);
    try {
      const d = await api.tierUpDashboard(25);
      if (isLatest()) setData(d);
    } catch (e) {
      if (isLatest()) setError(message(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [beginDashboard]);

  useEffect(() => { loadDashboard(); }, [loadDashboard]);

  // The map loads when its tab opens and again when the persona changes.
  const loadMap = useCallback(async () => {
    const isLatest = beginMap();
    setMapLoading(true);
    setMapError(null);
    try {
      const d = await api.tierUpMap(personaId);
      if (isLatest()) setMapData(d);
    } catch (e) {
      if (isLatest()) setMapError(message(e));
    } finally {
      if (isLatest()) setMapLoading(false);
    }
  }, [beginMap, personaId]);

  useEffect(() => {
    if (tab === 'map') loadMap();
  }, [tab, loadMap]);

  // Both lists arrive sorted by lift, largest first.
  const maxProductLift = data?.product_lift[0]?.lift ?? 0;
  const maxCategoryLift = data?.category_lift[0]?.lift ?? 0;
  const floor = fmtManwon(mapData?.candidate_ltv_floor_krw ?? CANDIDATE_LTV_FLOOR);

  const s = data?.summary;

  return (
    <>
      <PageHeader
        code="K"
        title="등급 상승 경로"
        meta={`Neptune 회원 거래 그래프, lift는 Gold 구매율을 Silver 구매율로 나눈 값, 후보는 LTV ${fmtManwon(CANDIDATE_LTV_FLOOR)} 이상 Silver 회원`}
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">대시보드를 불러오지 못했습니다. {error}</span>
            <button type="button" onClick={loadDashboard} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        <KpiStrip
          kpis={[
            { label: 'Silver 회원', value: s ? `${fmtInt(s.silver_count)}명` : '-' },
            { label: 'Gold 회원', value: s ? `${fmtInt(s.gold_count)}명` : '-' },
            {
              label: '업그레이드 후보',
              value: s ? `${fmtInt(s.candidates_count)}명` : '-',
              delta: s ? `Silver 중 LTV ${floor} 이상` : undefined,
            },
            { label: '후보 평균 LTV', value: s ? fmtManwon(s.avg_candidate_ltv_krw) : '-' },
          ]}
        />

        <div className="seg self-start" role="group" aria-label="보기 방식">
          {TABS.map((t) => (
            <button key={t.id} type="button" aria-pressed={tab === t.id} onClick={() => setTab(t.id)}>
              {t.label}
            </button>
          ))}
        </div>

        {tab === 'map' ? (
          <TierUpMap
            data={mapData}
            loading={mapLoading}
            error={mapError}
            onRetry={loadMap}
            selectedRegion={selectedRegion}
            onSelectRegion={setSelectedRegion}
          />
        ) : loading && !data ? (
          <Loading />
        ) : data ? (
          <>
            <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Panel title="카테고리별 lift" caption="Gold 구매자가 10명 이상인 카테고리, 상위 15개. Gold와 Silver 열은 구매자 수">
                {data.category_lift.length === 0 ? (
                  <p className="text-xs text-ink-500">조건에 맞는 카테고리가 없습니다</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    <li className="flex items-center gap-3 text-2xs text-ink-500" aria-hidden>
                      <span className="w-32 shrink-0">카테고리</span>
                      <span className="min-w-0 flex-1" />
                      <span className="w-14 shrink-0 text-right">lift</span>
                      <span className="w-12 shrink-0 text-right">Gold</span>
                      <span className="w-12 shrink-0 text-right">Silver</span>
                    </li>
                    {data.category_lift.map((c) => (
                      <li key={c.gs1_brick_code} className="flex items-center gap-3 text-xs">
                        <span className="w-32 shrink-0 truncate text-ink-100" title={c.name_ko || c.gs1_brick_code}>
                          {c.name_ko || c.gs1_brick_code}
                        </span>
                        <span className="meter min-w-0 flex-1">
                          <span style={{ width: barWidth(c.lift, maxCategoryLift) }} />
                        </span>
                        <span className={`w-14 shrink-0 text-right font-mono tabular-nums ${liftClass(c.lift)}`}>
                          {fmtLift(c.lift)}
                        </span>
                        <span
                          className="w-12 shrink-0 whitespace-nowrap text-right font-mono text-2xs tabular-nums text-ink-500"
                          title={`Gold 구매자 ${fmtInt(c.gold_buyers)}명`}
                        >
                          {fmtInt(c.gold_buyers)}명
                        </span>
                        <span
                          className="w-12 shrink-0 whitespace-nowrap text-right font-mono text-2xs tabular-nums text-ink-500"
                          title={`Silver 구매자 ${fmtInt(c.silver_buyers)}명`}
                        >
                          {fmtInt(c.silver_buyers)}명
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>

              <Panel
                title={`상품별 lift 상위 ${data.product_lift.length}개`}
                caption="Gold 구매자가 5명 이상인 상품"
              >
                {data.product_lift.length === 0 ? (
                  <p className="text-xs text-ink-500">조건에 맞는 상품이 없습니다</p>
                ) : (
                  <ul className="flex max-h-96 flex-col gap-2 overflow-y-auto pr-2">
                    {data.product_lift.map((p) => (
                      <li key={p.sku_id} className="flex items-center gap-3 text-xs">
                        <span className="w-44 shrink-0 truncate text-ink-100" title={`${p.name_ko} (${p.sku_id})`}>
                          {p.name_ko || p.sku_id}
                        </span>
                        <span className="meter min-w-0 flex-1">
                          <span style={{ width: barWidth(p.lift, maxProductLift) }} />
                        </span>
                        <span className={`w-14 shrink-0 text-right font-mono tabular-nums ${liftClass(p.lift)}`}>
                          {fmtLift(p.lift)}
                        </span>
                        <span className="w-8 shrink-0 text-right text-2xs text-ink-500">
                          {p.domain ? DOMAIN_LABEL[p.domain] ?? p.domain : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </section>

            <Panel
              title={`업그레이드 후보 상위 ${data.upgrade_candidates.length}명`}
              caption={`Silver 등급 중 LTV ${floor} 이상, LTV가 높은 순`}
            >
              {data.upgrade_candidates.length === 0 ? (
                <p className="text-xs text-ink-500">후보가 없습니다</p>
              ) : (
                <div className="max-h-80 overflow-y-auto">
                  <table className="table">
                    <thead>
                      <tr>
                        <th className="sticky top-0 bg-ink-900">회원</th>
                        <th className="sticky top-0 bg-ink-900">페르소나</th>
                        <th className="num sticky top-0 bg-ink-900">LTV</th>
                        <th className="num sticky top-0 bg-ink-900">Gold까지 남은 금액</th>
                        <th className="num sticky top-0 bg-ink-900">구매 횟수</th>
                        <th className="num sticky top-0 bg-ink-900">미구매</th>
                        <th className="num sticky top-0 bg-ink-900">이탈 위험</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.upgrade_candidates.map((m) => (
                        <tr key={m.member_id}>
                          <td>
                            <div className="flex items-center gap-2">
                              <span className="text-ink-100">{m.name_ko}</span>
                              <span className="sku-tag">{m.member_id}</span>
                            </div>
                          </td>
                          <td>{m.persona_label_ko || m.persona_id || '-'}</td>
                          <td className="num tabular-nums">{fmtManwon(m.ltv_krw)}</td>
                          <td className="num tabular-nums">{fmtManwon(m.gap_to_gold_krw)}</td>
                          <td className="num tabular-nums">{fmtInt(m.frequency)}회</td>
                          <td className="num tabular-nums">{fmtInt(m.recency_days)}일</td>
                          {/* `.table td` sets its own colour with a selector that outranks a
                              utility class on the cell, so the coloured figure is a span. */}
                          <td className="num tabular-nums">
                            <span className={riskClass(m.churn_risk)}>{fmtDecimal(m.churn_risk)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Panel>
          </>
        ) : null}
      </div>
    </>
  );
}

function Loading() {
  return (
    <p className="flex items-center gap-2 text-xs text-ink-400">
      <span className="live-dot" aria-hidden /> 불러오는 중
    </p>
  );
}

function Panel({ title, caption, children }: {
  title: string;
  /** One quiet line after the title: what the panel lists and by which rule. */
  caption?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="card p-4">
      <div className="mb-3 flex min-h-5 items-baseline gap-2">
        <h2 className="label shrink-0">{title}</h2>
        {caption && <span className="min-w-0 flex-1 truncate text-2xs text-ink-500" title={caption}>{caption}</span>}
      </div>
      {children}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-ink-800 px-3 py-2">
      <div className="text-2xs text-ink-500">{label}</div>
      <div className="mt-1 font-mono text-sm tabular-nums text-ink-100">{value}</div>
    </div>
  );
}

function TierUpMap({
  data, loading, error, onRetry, selectedRegion, onSelectRegion,
}: {
  data: api.TierUpMapResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selectedRegion: string | null;
  onSelectRegion: (code: string | null) => void;
}) {
  // Normalised by the region with the most candidates.
  const maxCandidates = useMemo(
    () => Math.max(0, ...(data?.regions ?? []).map((r) => r.candidate_count)),
    [data],
  );
  const fills: RegionFill[] = useMemo(() => {
    if (!data || maxCandidates <= 0) return [];
    return data.regions.map((r) => ({
      region_code: r.region_code,
      value: r.candidate_count / maxCandidates,
      scale: 'value',
    }));
  }, [data, maxCandidates]);

  const selected = useMemo(
    () => (selectedRegion ? data?.regions.find((r) => r.region_code === selectedRegion) ?? null : null),
    [data, selectedRegion],
  );
  const ranked = useMemo(
    () => (data?.regions ?? [])
      .filter((r) => r.candidate_count > 0)
      .sort((a, b) => b.candidate_count - a.candidate_count)
      .slice(0, 5),
    [data],
  );
  // The slice the figures on screen belong to, as the API reports it.
  const slice = data?.persona_label_ko ?? data?.persona_id ?? null;

  return (
    <div className="flex flex-col gap-5">
      {error && (
        <div className="notice notice-bad flex items-center gap-3" role="alert">
          <span className="min-w-0 flex-1 break-words">지도 데이터를 불러오지 못했습니다. {error}</span>
          <button type="button" onClick={onRetry} className="btn btn-sm btn-secondary shrink-0">
            다시 시도
          </button>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <section className="card flex flex-col gap-3 p-4">
          {data ? (
            <>
              <KoreaMapView
                regionFills={fills}
                selectedRegionCode={selectedRegion}
                // A second click on the selected region clears the selection.
                onRegionClick={(code) => onSelectRegion(code === selectedRegion ? null : code)}
                showLanes={false}
                height={MAP_HEIGHT}
              />
              <ScaleLegend label="시도별 업그레이드 후보" low="0명" high={`${fmtInt(maxCandidates)}명`} />
            </>
          ) : (
            <div className="flex items-center justify-center" style={{ height: MAP_HEIGHT }}>
              {loading ? <Loading /> : <p className="text-xs text-ink-500">지도 데이터가 없습니다</p>}
            </div>
          )}
        </section>

        <aside className="card flex flex-col gap-4 p-4">
          <div className="flex min-h-5 items-center gap-2">
            <h2 className="label shrink-0">
              {selected ? `${selected.name_ko || selected.region_code} 상세` : '시도별 업그레이드 후보'}
            </h2>
            {loading && data && <span className="live-dot" aria-hidden />}
            {/* The persona name is the part that gives way, not the title. */}
            {slice && (
              <span className="tag ml-auto block min-w-0 truncate" title={`${slice}에 연결된 회원만 집계`}>{slice}</span>
            )}
          </div>

          {selected ? (
            <div className="grid grid-cols-2 gap-2">
              <Stat label="Silver 회원" value={`${fmtInt(selected.silver_count)}명`} />
              <Stat label="Gold 회원" value={`${fmtInt(selected.gold_count)}명`} />
              <Stat label="업그레이드 후보" value={`${fmtInt(selected.candidate_count)}명`} />
              <Stat label="Silver 평균 LTV" value={fmtManwon(selected.avg_silver_ltv_krw)} />
              <Stat label="Gold까지 평균 남은 금액" value={fmtManwon(selected.avg_gap_to_gold_krw)} />
            </div>
          ) : (
            <p className="text-xs leading-5 text-ink-400">
              지도에서 시도를 누르면 그 지역의 Silver와 Gold 회원 수, 업그레이드 후보 수가 표시됩니다
            </p>
          )}

          <section>
            <h3 className="label mb-2">업그레이드 후보 상위 {ranked.length}개 시도</h3>
            {data && ranked.length === 0 ? (
              <p className="text-xs text-ink-500">이 조건에 해당하는 후보가 없습니다</p>
            ) : (
              <ul className="flex flex-col gap-1">
                {ranked.map((r) => (
                  <li key={r.region_code}>
                    <button
                      type="button"
                      aria-pressed={selectedRegion === r.region_code}
                      onClick={() => onSelectRegion(r.region_code)}
                      className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-xs transition-colors hover:bg-ink-800 aria-pressed:bg-ink-800"
                    >
                      <span className="min-w-0 flex-1 truncate text-left text-ink-100">
                        {r.name_ko || r.region_code}
                      </span>
                      <span className="font-mono tabular-nums text-ink-100">{fmtInt(r.candidate_count)}명</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className="mt-auto text-2xs leading-4 text-ink-500">
            거주 지역이 연결된 회원만 집계, 후보는 Silver 등급 중 LTV{' '}
            {fmtManwon(data?.candidate_ltv_floor_krw ?? CANDIDATE_LTV_FLOOR)} 이상, Gold 기준은{' '}
            {fmtManwon(data?.gold_threshold_krw ?? GOLD_THRESHOLD)}
          </p>
        </aside>
      </div>
    </div>
  );
}
