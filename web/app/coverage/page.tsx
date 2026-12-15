'use client';

// Scenario L: members of the active persona per sido (choropleth), the
// warehouses on top, and whether each sido has one within the reach radius.
// The API returns every dimension in one response, so switching the dimension
// recolours the map without a request; the radius and the persona reload it.

import { useCallback, useEffect, useMemo, useState } from 'react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { KpiStrip } from '@/components/KpiStrip';
import {
  KoreaMapView, MarkerLegend, ScaleLegend, MARKER_TYPES,
  type FillScale, type Marker as MapMarker, type MarkerType, type RegionFill,
} from '@/components/map/KoreaMapView';
import { fmtDecimal, fmtInt, fmtKm, fmtManwon, fmtPercentValue } from '@/lib/format';
import { useActivePersona } from '@/lib/persona-context';
import { useLatestRequest } from '@/lib/use-latest-request';

type Dim = api.CoverageDimension;

const DIMS: Dim[] = ['count', 'churn', 'ltv', 'uncov'];

const DIM_LABEL: Record<Dim, string> = {
  count: '회원 수',
  churn: '평균 이탈 위험',
  ltv: '평균 LTV',
  // A sido is reached or not as a whole, so this is a head count, not a share.
  uncov: '미도달 회원 수',
};

// Amounts on the value scale; where more is worse, the risk scale.
const DIM_SCALE: Record<Dim, FillScale> = {
  count: 'value',
  churn: 'risk',
  ltv: 'value',
  uncov: 'risk',
};

const TIERS = ['VIP', 'Gold', 'Silver', 'Bronze'] as const;

const RADIUS_MIN = 20;
const RADIUS_MAX = 200;
const RADIUS_STEP = 10;
/** The slider reloads the map once it has rested this long. */
const RADIUS_SETTLE_MS = 250;

function dimValue(r: api.RegionCoverage, dim: Dim): number {
  switch (dim) {
    case 'count': return r.members;
    case 'churn': return r.avg_churn_risk;
    case 'ltv': return r.avg_ltv_krw;
    case 'uncov': return r.covered ? 0 : r.members;
  }
}

function fmtDim(v: number, dim: Dim): string {
  if (dim === 'churn') return fmtDecimal(v, 2);
  if (dim === 'ltv') return fmtManwon(v);
  return `${fmtInt(v)}명`;
}

function markerType(type: string): MarkerType {
  return (MARKER_TYPES as readonly string[]).includes(type) ? (type as MarkerType) : 'lastmile';
}

export default function CoveragePage() {
  const { active } = useActivePersona();
  const [dim, setDim] = useState<Dim>('count');
  // `radiusDraft` follows the slider; `radius` is the value the map was asked for.
  const [radiusDraft, setRadiusDraft] = useState(80);
  const [radius, setRadius] = useState(80);
  const [data, setData] = useState<api.CoverageDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);
  const begin = useLatestRequest();
  const personaId = active?.id ?? null;

  useEffect(() => {
    if (radiusDraft === radius) return;
    const timer = setTimeout(() => setRadius(radiusDraft), RADIUS_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [radiusDraft, radius]);

  const load = useCallback(() => {
    const isLatest = begin();
    setLoading(true);
    setError(null);
    // `dimension` is left at its default: the response carries all four.
    api.coverageDashboard({ persona: personaId, radius_km: radius })
      .then((d) => { if (isLatest()) setData(d); })
      .catch((e) => { if (isLatest()) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (isLatest()) setLoading(false); });
  }, [begin, personaId, radius]);

  useEffect(load, [load]);

  // Each dimension is normalised by its own maximum, so the scale always spans
  // the map instead of every sido landing in the lowest step.
  const dimMax = useMemo(
    () => (data ? Math.max(0, ...data.regions.map((r) => dimValue(r, dim))) : 0),
    [data, dim],
  );

  const fills = useMemo<RegionFill[]>(() => {
    if (!data || dimMax <= 0) return [];
    return data.regions.map((r) => ({
      region_code: r.region_code,
      value: dimValue(r, dim) / dimMax,
      scale: DIM_SCALE[dim],
    }));
  }, [data, dim, dimMax]);

  const markers = useMemo<MapMarker[]>(() => {
    if (!data) return [];
    return data.warehouses.map((w) => ({
      id: w.warehouse_id,
      name: w.name_ko,
      type: markerType(w.type),
      coordinates: [w.lng, w.lat] as [number, number],
    }));
  }, [data]);

  const markerTypes = useMemo(
    () => MARKER_TYPES.filter((t) => markers.some((m) => m.type === t)),
    [markers],
  );

  const selected = useMemo(
    () => (selectedRegion ? data?.regions.find((r) => r.region_code === selectedRegion) ?? null : null),
    [data, selectedRegion],
  );

  const nearestName = useMemo(() => {
    if (!data || !selected?.nearest_warehouse_id) return null;
    return data.warehouses.find((w) => w.warehouse_id === selected.nearest_warehouse_id)?.name_ko ?? null;
  }, [data, selected]);

  const uncoveredTop = useMemo(() => {
    if (!data) return [];
    return data.regions
      .filter((r) => !r.covered && r.members > 0)
      .sort((a, b) => b.members - a.members)
      .slice(0, 5);
  }, [data]);

  const summary = data?.summary;
  const kpis = summary
    ? [
        {
          label: active ? `${active.label} 회원` : '전체 회원',
          value: fmtInt(summary.total_members),
          delta: '거주 시도가 있는 회원',
        },
        {
          label: '도달 회원 비율',
          value: fmtPercentValue(summary.coverage_pct),
          delta: `${fmtInt(summary.total_members)}명 중 ${fmtInt(summary.covered_members)}명`,
        },
        {
          label: '미도달 회원',
          value: fmtInt(summary.uncovered_members),
          delta: `${summary.radius_km}km 안에 거점 없음`,
        },
        {
          label: '미도달 회원이 가장 많은 시도',
          value: summary.top_uncovered_region_ko ?? '없음',
          delta: summary.top_uncovered_region_ko
            ? `${fmtInt(summary.top_uncovered_member_count)}명 미도달`
            : '모든 시도가 도달 범위',
        },
      ]
    : null;

  const meta = `시도 17개${data ? `, 거점 ${data.warehouses.length}개` : ''}, 도달 반경 ${radius}km, 시도 중심점에서 가장 가까운 거점까지의 직선거리로 판정`;

  return (
    <>
      <PageHeader code="L" title="회원-거점 커버리지" meta={meta} />

      {/* On a wide screen the page is exactly one viewport: the controls and
          the figures take what they need, the two panes share the rest and
          scroll on their own. */}
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-5 px-6 py-6 xl:h-[calc(100vh-3.5rem)] xl:min-h-[46rem]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="seg" role="group" aria-label="지도에 표시할 값">
            {DIMS.map((d) => (
              <button key={d} type="button" aria-pressed={dim === d} onClick={() => setDim(d)}>
                {DIM_LABEL[d]}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2 text-xs text-ink-300">
            도달 반경
            <input
              type="range"
              min={RADIUS_MIN}
              max={RADIUS_MAX}
              step={RADIUS_STEP}
              value={radiusDraft}
              onChange={(e) => setRadiusDraft(Number(e.target.value))}
              className="w-32 accent-accent-500"
            />
            <span className="w-12 text-right font-mono tabular-nums text-ink-100">{radiusDraft}km</span>
          </label>
          {loading && data && (
            <span className="flex items-center gap-2 text-xs text-ink-400">
              <span className="live-dot" aria-hidden /> 다시 계산하는 중
            </span>
          )}
        </div>

        {kpis && <KpiStrip kpis={kpis} />}

        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">커버리지를 불러오지 못했습니다. {error}</span>
            <button type="button" onClick={load} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        {summary && summary.total_members === 0 && !error && (
          <p className="notice">
            {active ? `${active.label} 페르소나에 해당하는 회원이 없습니다` : '거주 시도가 있는 회원이 없습니다'}
          </p>
        )}

        <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1fr)_360px] xl:grid-rows-[minmax(0,1fr)]">
          <section className="card flex h-[40rem] flex-col overflow-hidden xl:h-auto xl:min-h-0">
            <div className="relative min-h-0 flex-1">
              {data ? (
                <div className="absolute inset-0 p-2">
                  <KoreaMapView
                    markers={markers}
                    regionFills={fills}
                    selectedRegionCode={selectedRegion}
                    onRegionClick={(code) => setSelectedRegion((cur) => (cur === code ? null : code))}
                    showLanes={false}
                    height="100%"
                  />
                </div>
              ) : (
                <div className="absolute inset-0 flex items-center justify-center">
                  {loading ? (
                    <p className="flex items-center gap-2 text-sm text-ink-400">
                      <span className="live-dot" aria-hidden /> 커버리지를 불러오는 중
                    </p>
                  ) : (
                    <p className="text-sm text-ink-500">표시할 데이터가 없습니다</p>
                  )}
                </div>
              )}
            </div>
            {data && (
              <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-t border-ink-700 px-4 py-3">
                {dimMax > 0 && (
                  <ScaleLegend
                    scale={DIM_SCALE[dim]}
                    label={DIM_LABEL[dim]}
                    low={fmtDim(0, dim)}
                    high={fmtDim(dimMax, dim)}
                  />
                )}
                {markerTypes.length > 0 && <MarkerLegend types={markerTypes} />}
              </div>
            )}
          </section>

          <aside className="card flex h-[40rem] flex-col overflow-hidden xl:h-auto xl:min-h-0">
            <div className="flex h-10 shrink-0 items-center border-b border-ink-700 px-4">
              <h2 className="label">{selected ? `${selected.name_ko} 상세` : '시도 상세'}</h2>
            </div>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
              {selected ? (
                <RegionDetail region={selected} nearestName={nearestName} />
              ) : (
                <p className="text-xs leading-5 text-ink-500">
                  지도에서 시도를 누르면 회원 수, 등급 구성, 가장 가까운 거점이 여기에 표시됩니다
                </p>
              )}

              {uncoveredTop.length > 0 && (
                <section className="border-t border-ink-700 pt-4">
                  <h3 className="label mb-2">미도달 회원이 많은 시도</h3>
                  <ul className="flex flex-col gap-1">
                    {uncoveredTop.map((r) => {
                      const on = selectedRegion === r.region_code;
                      return (
                        <li key={r.region_code}>
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() => setSelectedRegion(r.region_code)}
                            className={`flex h-8 w-full items-center gap-3 rounded-md px-2 text-left text-xs transition-colors ${
                              on
                                ? 'bg-ink-800 text-ink-100 ring-1 ring-inset ring-ink-600'
                                : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate">{r.name_ko}</span>
                            <span className="shrink-0 font-mono tabular-nums text-ink-100">{fmtInt(r.members)}명</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}
            </div>
          </aside>
        </div>

        <p className="shrink-0 text-xs text-ink-500">
          합성 데이터입니다. 회원의 거주 시도는 페르소나별 분포에 따라 생성한 가상 위치입니다.
        </p>
      </div>
    </>
  );
}

function RegionDetail({ region, nearestName }: { region: api.RegionCoverage; nearestName: string | null }) {
  const total = Math.max(1, region.members);
  return (
    <section className="space-y-4">
      <dl className="grid grid-cols-2 gap-2">
        <Stat label="회원 수">{fmtInt(region.members)}명</Stat>
        <Stat label="도달 여부">
          <span className={region.covered ? 'badge badge-ok' : 'badge badge-bad'}>
            {region.covered ? '도달' : '미도달'}
          </span>
        </Stat>
        <Stat label="평균 이탈 위험">{fmtDecimal(region.avg_churn_risk, 2)}</Stat>
        <Stat label="평균 LTV">{fmtManwon(region.avg_ltv_krw)}</Stat>
      </dl>

      <div>
        <h3 className="label mb-2">가장 가까운 거점</h3>
        {region.nearest_warehouse_id ? (
          <div className="flex items-center gap-2 text-xs">
            <span className="min-w-0 truncate text-ink-100">{nearestName ?? '이름 없음'}</span>
            <span className="sku-tag shrink-0">{region.nearest_warehouse_id}</span>
            <span className="ml-auto shrink-0 font-mono tabular-nums text-ink-300">
              {fmtKm(region.nearest_warehouse_km)}
            </span>
          </div>
        ) : (
          <p className="text-xs text-ink-500">거점 정보가 없습니다</p>
        )}
      </div>

      <div>
        <h3 className="label mb-2">등급 구성</h3>
        <ul className="space-y-3">
          {TIERS.map((t) => {
            const n = region.tier_mix[t] ?? 0;
            const pct = (n / total) * 100;
            return (
              <li key={t} className="text-xs">
                <div className="mb-1 flex items-baseline justify-between gap-2">
                  <span className="text-ink-300">{t}</span>
                  <span className="font-mono text-2xs tabular-nums text-ink-400">
                    {fmtInt(n)}명, {fmtPercentValue(pct, 0)}
                  </span>
                </div>
                <div className="meter"><span style={{ width: `${pct}%` }} /></div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-md border border-ink-700 bg-ink-800 px-3 py-2">
      <dt className="text-2xs text-ink-500">{label}</dt>
      <dd className="mt-1 text-sm tabular-nums text-ink-100">{children}</dd>
    </div>
  );
}
