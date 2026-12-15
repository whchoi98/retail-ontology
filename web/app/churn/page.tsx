'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';

import * as api from '@/lib/api-client';
import { KpiStrip } from '@/components/KpiStrip';
import { PageHeader } from '@/components/PageHeader';
import { KoreaMapView, ScaleLegend, type RegionFill } from '@/components/map/KoreaMapView';
import { fmtDecimal, fmtInt, fmtManwon, fmtPct, fmtWon } from '@/lib/format';
import { useActivePersona } from '@/lib/persona-context';
import { useLatestRequest } from '@/lib/use-latest-request';

// Cytoscape imports browser-only globals; load client-side only.
const CytoscapeView = dynamic(
  () => import('@/components/graph/CytoscapeView').then((m) => m.CytoscapeView),
  { ssr: false },
);

type Tab = 'dashboard' | 'map';

const TABS: { id: Tab; label: string }[] = [
  { id: 'dashboard', label: '대시보드' },
  { id: 'map', label: '지도' },
];

const CHANNEL_LABEL: Record<string, string> = {
  kakao: '카카오톡',
  push: '앱 푸시',
  email: '이메일',
  sms: 'SMS',
  visit: '매장 방문',
};

const EMPTY_GRAPH: api.Subgraph = { nodes: [], edges: [] };

// The map keeps its place under the KPI row and the tab switch on a laptop
// screen, and stops growing on a tall one.
const MAP_HEIGHT = 'max(480px, min(760px, calc(100vh - 24rem)))';

/** Colour only where the score is a risk: high is bad, middle is a warning.
 *  `low` is the text role of a score that is neither. In a table the class
 *  goes on a span inside the cell: `.table td` sets its own colour with a
 *  selector that outranks a utility class on the cell. */
function riskClass(risk: number, low = 'text-ink-300'): string {
  if (risk >= 0.7) return 'text-bad';
  if (risk >= 0.4) return 'text-warn';
  return low;
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : '요청에 실패했습니다';
}

export default function ChurnPage() {
  const { active } = useActivePersona();
  const personaId = active?.id ?? null;
  const [tab, setTab] = useState<Tab>('dashboard');

  const [data, setData] = useState<api.ChurnDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<api.ChurnMemberDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [mapData, setMapData] = useState<api.ChurnMapResponse | null>(null);
  const [mapLoading, setMapLoading] = useState(false);
  const [mapError, setMapError] = useState<string | null>(null);
  const [selectedRegion, setSelectedRegion] = useState<string | null>(null);

  // One token per kind of request: a member drill-down must not cancel the
  // dashboard load, and the other way round.
  const beginDashboard = useLatestRequest();
  const beginDetail = useLatestRequest();
  const beginMap = useLatestRequest();

  const loadDashboard = useCallback(async () => {
    const isLatest = beginDashboard();
    setLoading(true);
    setError(null);
    try {
      const d = await api.churnDashboard(30);
      if (!isLatest()) return;
      setData(d);
      // The first row is open by default, unless a row was already picked.
      setSelectedId((cur) => cur ?? d.top_at_risk[0]?.member_id ?? null);
    } catch (e) {
      if (isLatest()) setError(message(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [beginDashboard]);

  useEffect(() => { loadDashboard(); }, [loadDashboard]);

  const loadDetail = useCallback(async (memberId: string) => {
    const isLatest = beginDetail();
    setDetail(null);
    setDetailError(null);
    setDetailLoading(true);
    try {
      const d = await api.churnMember(memberId);
      if (isLatest()) setDetail(d);
    } catch (e) {
      if (isLatest()) setDetailError(message(e));
    } finally {
      if (isLatest()) setDetailLoading(false);
    }
  }, [beginDetail]);

  useEffect(() => {
    if (selectedId) loadDetail(selectedId);
  }, [selectedId, loadDetail]);

  // The map loads when its tab opens and again when the persona changes.
  const loadMap = useCallback(async () => {
    const isLatest = beginMap();
    setMapLoading(true);
    setMapError(null);
    try {
      const d = await api.churnMap(personaId);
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

  // Until the drill-down arrives (or if it fails) the graph is the dashboard's
  // own: the ten members most at risk with their tiers and personas.
  const graph = detail?.subgraph ?? data?.subgraph ?? EMPTY_GRAPH;
  // Node ids are graph ids, not member ids: the anchor is found by property.
  const anchorIds = useMemo(
    // Transactions and touchpoints carry `member_id` too; only the member is the anchor.
    () => graph.nodes
      .filter((n) => n.data.label === 'Member' && n.data.member_id === selectedId)
      .map((n) => n.data.id),
    [graph, selectedId],
  );

  const s = data?.summary;

  return (
    <>
      <PageHeader
        code="I"
        title="이탈 위험 진단"
        meta="Neptune 회원 그래프, RFM 기반 이탈 위험 점수, 0.7 이상을 고위험으로 집계, 윈백 캠페인 추천"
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
            { label: '전체 회원', value: s ? `${fmtInt(s.total_members)}명` : '-' },
            {
              label: '고위험 회원',
              value: s ? `${fmtInt(s.high_risk_count)}명` : '-',
              delta: s ? `전체의 ${fmtPct(s.high_risk_pct)}, 위험 점수 0.7 이상` : undefined,
            },
            { label: 'VIP 고위험 회원', value: s ? `${fmtInt(s.vip_at_risk_count)}명` : '-' },
            {
              label: '평균 미구매 기간',
              value: s ? `${fmtDecimal(s.avg_recency_days, 1)}일` : '-',
              delta: s ? '마지막 구매 이후 경과일' : undefined,
            },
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
          <ChurnMap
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
          <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-5">
              <Panel title="등급별 위험 분포">
                <table className="table">
                  <thead>
                    <tr>
                      <th>등급</th>
                      <th className="num">회원</th>
                      <th className="num">고위험</th>
                      <th className="num">평균 위험</th>
                      <th className="num">평균 LTV</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.tier_breakdown.map((t) => (
                      <tr key={t.tier}>
                        <td><span className="tag">{t.tier}</span></td>
                        <td className="num tabular-nums">{fmtInt(t.total)}</td>
                        <td className="num tabular-nums">
                          <span className={t.at_risk > 0 ? 'text-bad' : 'text-ink-500'}>{fmtInt(t.at_risk)}</span>
                        </td>
                        <td className="num tabular-nums">
                          <span className={riskClass(t.avg_churn_risk)}>{fmtDecimal(t.avg_churn_risk)}</span>
                        </td>
                        <td className="num tabular-nums">{fmtManwon(t.avg_ltv_krw)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Panel>

              <Panel title="페르소나별 위험 분포">
                {data.persona_breakdown.length === 0 ? (
                  <p className="text-xs text-ink-500">페르소나에 연결된 회원이 없습니다</p>
                ) : (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>페르소나</th>
                        <th className="num">회원</th>
                        <th className="num">고위험</th>
                        <th className="num">평균 위험</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.persona_breakdown.map((p) => (
                        <tr key={p.persona_id}>
                          <td>{p.persona_label_ko || p.persona_id}</td>
                          <td className="num tabular-nums">{fmtInt(p.total)}</td>
                          <td className="num tabular-nums">
                            <span className={p.at_risk > 0 ? 'text-bad' : 'text-ink-500'}>{fmtInt(p.at_risk)}</span>
                          </td>
                          <td className="num tabular-nums">
                            <span className={riskClass(p.avg_churn_risk)}>{fmtDecimal(p.avg_churn_risk)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Panel>

              <Panel title="추천 윈백 캠페인" caption="예상 응답률은 타깃 페르소나 유무로 정한 추정값">
                {data.recommended_winback.length === 0 ? (
                  <p className="text-xs text-ink-500">등록된 윈백 캠페인이 없습니다</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {data.recommended_winback.map((c) => (
                      <li key={c.campaign_id} className="rounded-md border border-ink-700 bg-ink-800 p-3">
                        <div className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-sm text-ink-100">{c.name_ko}</span>
                          <span className="tag">{CHANNEL_LABEL[c.channel] ?? c.channel}</span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-400">
                          <span>
                            예상 응답률{' '}
                            <span className="font-mono tabular-nums text-ink-100">
                              {fmtPct(c.expected_response_rate, 0)}
                            </span>
                          </span>
                          {c.target_persona_ids.length > 0 && <span>대상 페르소나</span>}
                          {c.target_persona_ids.map((pid) => (
                            <span key={pid} className="sku-tag">{pid}</span>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </Panel>
            </div>

            <div className="flex min-w-0 flex-col gap-5">
              <Panel title={`이탈 위험 상위 ${data.top_at_risk.length}명`} caption="행을 누르면 아래 그래프가 바뀝니다">
                <div className="max-h-72 overflow-y-auto">
                  <table className="table">
                    <thead>
                      <tr>
                        <th className="sticky top-0 bg-ink-900">회원</th>
                        <th className="sticky top-0 bg-ink-900">등급</th>
                        <th className="num sticky top-0 bg-ink-900">위험</th>
                        <th className="num sticky top-0 bg-ink-900">미구매</th>
                        <th className="num sticky top-0 bg-ink-900">LTV</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.top_at_risk.map((m) => (
                        <tr
                          key={m.member_id}
                          className="is-row cursor-pointer"
                          aria-selected={selectedId === m.member_id}
                          tabIndex={0}
                          onClick={() => setSelectedId(m.member_id)}
                          onKeyDown={(e) => {
                            if (e.key !== 'Enter' && e.key !== ' ') return;
                            e.preventDefault();
                            setSelectedId(m.member_id);
                          }}
                        >
                          <td>
                            <div className="flex items-center gap-2">
                              <span className="text-ink-100">{m.name_ko}</span>
                              <span className="sku-tag">{m.member_id}</span>
                            </div>
                          </td>
                          <td><span className="tag">{m.tier}</span></td>
                          <td className="num tabular-nums">
                            <span className={riskClass(m.churn_risk)}>{fmtDecimal(m.churn_risk)}</span>
                          </td>
                          <td className="num tabular-nums">{fmtInt(m.recency_days)}일</td>
                          <td className="num tabular-nums">{fmtManwon(m.ltv_krw)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Panel>

              <Panel
                title={detail ? `${detail.member.name_ko} 연결 그래프` : '회원 연결 그래프'}
                caption={
                  detail
                    ? '등급, 페르소나, 최근 거래와 터치포인트 각각 최대 5건'
                    : '위험 상위 10명과 등급, 페르소나'
                }
                aside={
                  detailLoading ? (
                    <span className="flex items-center gap-2 text-xs text-ink-400">
                      <span className="live-dot" aria-hidden /> 불러오는 중
                    </span>
                  ) : detail ? (
                    <span className="sku-tag">{detail.member.member_id}</span>
                  ) : null
                }
              >
                {detailError && selectedId && (
                  <div className="notice notice-bad mb-3 flex items-center gap-3" role="alert">
                    <span className="min-w-0 flex-1 break-words">회원 상세를 불러오지 못했습니다. {detailError}</span>
                    <button
                      type="button"
                      onClick={() => loadDetail(selectedId)}
                      className="btn btn-sm btn-secondary shrink-0"
                    >
                      다시 시도
                    </button>
                  </div>
                )}
                {graph.nodes.length > 0 ? (
                  <CytoscapeView graph={graph} anchorIds={anchorIds} height={320} />
                ) : (
                  <p className="notice">표시할 그래프가 없습니다</p>
                )}

                {detail && (
                  <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="rounded-md border border-ink-700 bg-ink-800 p-3">
                      <div className="label">최근 거래 {detail.transactions.length}건</div>
                      {detail.transactions.length === 0 ? (
                        <p className="mt-2 text-xs text-ink-500">거래가 없습니다</p>
                      ) : (
                        <ul className="mt-2 flex flex-col gap-1 text-xs">
                          {detail.transactions.slice(0, 3).map((t) => (
                            <li key={t.transaction_id} className="flex items-baseline gap-2">
                              <span className="shrink-0 font-mono text-2xs text-ink-500 tabular-nums">{t.ts}</span>
                              <span className="min-w-0 flex-1 truncate text-ink-200">
                                {t.product_name_ko ?? t.sku_id ?? '-'}
                              </span>
                              <span className="shrink-0 font-mono tabular-nums text-ink-100">
                                {fmtWon(t.amount_krw)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="rounded-md border border-ink-700 bg-ink-800 p-3">
                      <div className="label">캠페인 응답률</div>
                      <div className="mt-2 flex items-baseline gap-2">
                        <span className="font-mono text-sm tabular-nums text-ink-100">
                          {fmtPct(detail.response_rate, 0)}
                        </span>
                        <span className="text-2xs text-ink-500">
                          최근 터치포인트 {detail.touchpoints.length}건 기준
                        </span>
                      </div>
                      {detail.recommended_campaign && (
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-ink-500">추천 캠페인</span>
                          <span className="text-ink-100">{detail.recommended_campaign.name_ko}</span>
                          <span className="tag">
                            {CHANNEL_LABEL[detail.recommended_campaign.channel] ?? detail.recommended_campaign.channel}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Panel>
            </div>
          </section>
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

function Panel({
  title, caption, aside, children,
}: {
  title: string;
  /** One quiet line after the title: what the panel holds or how it is computed. */
  caption?: string;
  aside?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="card p-4">
      <div className="mb-3 flex min-h-5 items-baseline gap-2">
        <h2 className="label shrink-0">{title}</h2>
        {caption && <span className="min-w-0 flex-1 truncate text-2xs text-ink-500" title={caption}>{caption}</span>}
        {aside && <span className="ml-auto shrink-0">{aside}</span>}
      </div>
      {children}
    </div>
  );
}

function Stat({ label, value, className = 'text-ink-100' }: { label: string; value: string; className?: string }) {
  return (
    <div className="rounded-md bg-ink-800 px-3 py-2">
      <div className="text-2xs text-ink-500">{label}</div>
      <div className={`mt-1 font-mono text-sm tabular-nums ${className}`}>{value}</div>
    </div>
  );
}

function ChurnMap({
  data, loading, error, onRetry, selectedRegion, onSelectRegion,
}: {
  data: api.ChurnMapResponse | null;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  selectedRegion: string | null;
  onSelectRegion: (code: string | null) => void;
}) {
  // Normalised by the highest regional average, so the steps spread over the
  // regions instead of all landing in one.
  const maxRisk = useMemo(
    () => Math.max(0, ...(data?.regions ?? []).map((r) => r.avg_churn_risk)),
    [data],
  );
  const fills: RegionFill[] = useMemo(() => {
    if (!data || maxRisk <= 0) return [];
    return data.regions.map((r) => ({
      region_code: r.region_code,
      value: r.avg_churn_risk / maxRisk,
      scale: 'risk',
    }));
  }, [data, maxRisk]);

  const selected = useMemo(
    () => (selectedRegion ? data?.regions.find((r) => r.region_code === selectedRegion) ?? null : null),
    [data, selectedRegion],
  );
  const ranked = useMemo(
    () => (data?.regions ?? [])
      .filter((r) => r.members > 0)
      .sort((a, b) => b.avg_churn_risk - a.avg_churn_risk)
      .slice(0, 5),
    [data],
  );
  // The slice the figures on screen belong to, as the API reports it.
  const slice = data?.persona_label_ko ?? data?.persona_id ?? null;
  const threshold = data?.high_risk_threshold ?? 0.7;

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
              <ScaleLegend scale="risk" label="시도별 평균 이탈 위험" low="0" high={fmtDecimal(maxRisk)} />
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
              {selected ? `${selected.name_ko || selected.region_code} 상세` : '시도별 이탈 위험'}
            </h2>
            {loading && data && <span className="live-dot" aria-hidden />}
            {/* The persona name is the part that gives way, not the title. */}
            {slice && (
              <span className="tag ml-auto block min-w-0 truncate" title={`${slice}에 연결된 회원만 집계`}>{slice}</span>
            )}
          </div>

          {selected ? (
            <div className="grid grid-cols-2 gap-2">
              <Stat label="회원" value={`${fmtInt(selected.members)}명`} />
              <Stat
                label={`고위험 (${fmtDecimal(threshold, 1)} 이상)`}
                value={`${fmtInt(selected.at_risk)}명, ${fmtPct(selected.at_risk / Math.max(1, selected.members), 0)}`}
                className={selected.at_risk > 0 ? 'text-bad' : 'text-ink-100'}
              />
              <Stat
                label="평균 위험"
                value={fmtDecimal(selected.avg_churn_risk)}
                className={riskClass(selected.avg_churn_risk, 'text-ink-100')}
              />
              <Stat label="평균 LTV" value={fmtManwon(selected.avg_ltv_krw)} />
            </div>
          ) : (
            <p className="text-xs leading-5 text-ink-400">
              지도에서 시도를 누르면 그 지역의 회원 수, 고위험 비율, 평균 LTV가 표시됩니다
            </p>
          )}

          <section>
            <h3 className="label mb-2">평균 이탈 위험 상위 {ranked.length}개 시도</h3>
            {data && ranked.length === 0 ? (
              <p className="text-xs text-ink-500">이 조건에 해당하는 회원이 없습니다</p>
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
                      <span className="font-mono text-2xs tabular-nums text-ink-500">
                        고위험 {fmtInt(r.at_risk)}명, 회원 {fmtInt(r.members)}명
                      </span>
                      <span className={`w-8 text-right font-mono tabular-nums ${riskClass(r.avg_churn_risk)}`}>
                        {fmtDecimal(r.avg_churn_risk)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <p className="mt-auto text-2xs leading-4 text-ink-500">
            거주 지역이 연결된 회원만 집계, 고위험 기준은 위험 점수 {fmtDecimal(threshold)} 이상
          </p>
        </aside>
      </div>
    </div>
  );
}
