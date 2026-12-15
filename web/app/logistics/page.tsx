'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { KpiStrip } from '@/components/KpiStrip';
import { LogisticsChatPanel } from '@/components/LogisticsChatPanel';
import {
  KoreaMapView, MarkerLegend, MARKER_TYPES, MARKER_TYPE_LABEL,
  type Lane, type Marker as MapMarker, type MarkerType,
} from '@/components/map/KoreaMapView';
import { fmtDecimal, fmtInt, fmtPct } from '@/lib/format';
import { useLatestRequest } from '@/lib/use-latest-request';

type RightTab = 'detail' | 'chat';

// Carrier.mode as the generator writes it (data/synthetic/logistics.py).
const CARRIER_MODE: Record<string, string> = {
  parcel: '택배',
  ftl: '화물',
  cold: '냉장 운송',
};

// Only a shipment that needs attention takes a colour.
const SHIPMENT_STATUS: Record<string, { label: string; className: string }> = {
  delivered: { label: '배송 완료', className: 'badge' },
  in_transit: { label: '운송 중', className: 'badge' },
  delayed: { label: '지연', className: 'badge badge-warn' },
  exception: { label: '예외', className: 'badge badge-bad' },
};

/** Rows shown of what the API returns (30 shipments, 30 inventory rows). */
const SHIPMENTS_SHOWN = 8;
const INVENTORY_SHOWN = 12;
const INVENTORY_LIMIT = 30;

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export default function LogisticsPage() {
  const [data, setData] = useState<api.LogisticsNetworkResponse | null>(null);
  const [kpi, setKpi] = useState<api.LogisticsKpi | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedWh, setSelectedWh] = useState<string | null>(null);
  const [selectedCarrier, setSelectedCarrier] = useState<string | null>(null);
  const [detail, setDetail] = useState<api.WarehouseDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [inventory, setInventory] = useState<api.InventoryListResponse | null>(null);
  const [showLanes, setShowLanes] = useState(true);
  const [typeFilter, setTypeFilter] = useState<Set<MarkerType>>(() => new Set(MARKER_TYPES));
  const [rightTab, setRightTab] = useState<RightTab>('detail');
  const beginNetwork = useLatestRequest();
  const beginDetail = useLatestRequest();

  const loadNetwork = useCallback(() => {
    const isLatest = beginNetwork();
    setLoading(true);
    setError(null);
    api.logisticsNetwork()
      .then((d) => { if (isLatest()) setData(d); })
      .catch((e) => { if (isLatest()) setError(errorText(e)); })
      .finally(() => { if (isLatest()) setLoading(false); });
    // The figures above the map are an extra; the map works without them.
    api.logisticsStatus()
      .then((k) => { if (isLatest()) setKpi(k); })
      .catch(() => {});
  }, [beginNetwork]);

  useEffect(loadNetwork, [loadNetwork]);

  const loadDetail = useCallback((whId: string) => {
    const isLatest = beginDetail();
    setDetail(null);
    setInventory(null);
    setDetailError(null);
    setDetailLoading(true);
    api.warehouseDetail(whId)
      .then((d) => { if (isLatest()) setDetail(d); })
      .catch((e) => { if (isLatest()) setDetailError(errorText(e)); })
      .finally(() => { if (isLatest()) setDetailLoading(false); });
    api.inventoryAtWarehouse(whId, INVENTORY_LIMIT)
      .then((inv) => { if (isLatest()) setInventory(inv); })
      .catch(() => { if (isLatest()) setInventory(null); });
  }, [beginDetail]);

  function selectWarehouse(whId: string | null) {
    setSelectedWh(whId);
    if (whId) {
      // A marker tap is a question about that site: bring its panel forward.
      setRightTab('detail');
      loadDetail(whId);
    } else {
      beginDetail(); // drops whatever is still in flight
      setDetail(null);
      setInventory(null);
      setDetailError(null);
      setDetailLoading(false);
    }
  }

  function toggleCarrier(carrierId: string) {
    const next = selectedCarrier === carrierId ? null : carrierId;
    setSelectedCarrier(next);
    // The selection is only visible on the lanes.
    if (next) setShowLanes(true);
  }

  function toggleType(t: MarkerType) {
    setTypeFilter((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t); else next.add(t);
      return next;
    });
  }

  const markers: MapMarker[] = useMemo(() => {
    if (!data) return [];
    return data.warehouses
      .filter((w) => typeFilter.has(w.type))
      .map((w) => ({
        id: w.wh_id,
        name: w.name_ko,
        type: w.type,
        coordinates: [w.lng, w.lat] as [number, number],
        cold: w.cold_chain,
      }));
  }, [data, typeFilter]);

  // A lane is drawn when both of its ends are; the lanes of the selected
  // carrier and of the selected warehouse are the highlighted ones.
  const lanes: Lane[] = useMemo(() => {
    if (!data || !showLanes) return [];
    const whById = new Map(data.warehouses.map((w) => [w.wh_id, w]));
    const out: Lane[] = [];
    for (const r of data.routes) {
      const a = whById.get(r.from_wh_id);
      const b = whById.get(r.to_wh_id);
      if (!a || !b || !typeFilter.has(a.type) || !typeFilter.has(b.type)) continue;
      const on =
        (selectedCarrier !== null && r.carrier_id === selectedCarrier) ||
        (selectedWh !== null && (r.from_wh_id === selectedWh || r.to_wh_id === selectedWh));
      out.push({
        id: r.route_id,
        from: [a.lng, a.lat],
        to: [b.lng, b.lat],
        carrier_id: r.carrier_id,
        tone: on ? 'highlight' : 'normal',
      });
    }
    return out;
  }, [data, showLanes, typeFilter, selectedCarrier, selectedWh]);

  const routesByCarrier = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of data?.routes ?? []) m.set(r.carrier_id, (m.get(r.carrier_id) ?? 0) + 1);
    return m;
  }, [data]);

  const highlightedLanes = lanes.filter((l) => l.tone === 'highlight').length;
  const hasColdSite = markers.some((m) => m.cold);

  const kpis = kpi
    ? [
        {
          label: '운송 중 출하',
          value: fmtInt(kpi.in_transit + kpi.delayed),
          delta: `정상 ${fmtInt(kpi.in_transit)}건, 지연 ${fmtInt(kpi.delayed)}건`,
        },
        {
          // on_time_rate is delivered / total in the API, not a punctuality measure.
          label: '배송 완료율',
          value: fmtPct(kpi.on_time_rate),
          delta: `전체 ${fmtInt(kpi.total_shipments)}건 중 ${fmtInt(kpi.delivered)}건 완료`,
        },
        {
          label: '평균 운송 시간',
          value: `${fmtDecimal(kpi.avg_transit_hours, 1)}시간`,
          delta: '출하가 지나는 구간의 계획 시간 평균',
        },
        {
          label: '예외 출하',
          value: fmtInt(kpi.exception),
          delta: '상태가 예외인 출하',
        },
        {
          label: '주요 이벤트',
          value: fmtInt(kpi.active_events),
          delta: '심각도 3 이상',
        },
      ]
    : null;

  const meta = data
    ? `거점 ${data.warehouses.length}개, 구간 ${data.routes.length}개, 운송사 ${data.carriers.length}개, Neptune openCypher 조회, 물류 도우미는 Sonnet 5.5 도구 호출`
    : 'Neptune openCypher 조회, 물류 도우미는 Sonnet 5.5 도구 호출';

  return (
    <>
      <PageHeader code="H" title="물류 네트워크" meta={meta} />

      {/* On a wide screen the page is exactly one viewport: the figures and the
          filters take what they need, the two panes share the rest and scroll
          on their own. */}
      <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-5 px-6 py-6 xl:h-[calc(100vh-3.5rem)] xl:min-h-[46rem]">
        {kpis && <KpiStrip kpis={kpis} />}

        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex items-center gap-2">
            <span className="label">거점 유형</span>
            <div className="seg" role="group" aria-label="거점 유형">
              {MARKER_TYPES.map((t) => (
                <button key={t} type="button" aria-pressed={typeFilter.has(t)} onClick={() => toggleType(t)}>
                  {MARKER_TYPE_LABEL[t]}
                </button>
              ))}
            </div>
          </div>
          <label className="flex items-center gap-2 text-xs text-ink-300">
            <input
              type="checkbox"
              checked={showLanes}
              onChange={(e) => setShowLanes(e.target.checked)}
              className="h-4 w-4 accent-accent-500"
            />
            구간 표시
          </label>
          {/* What the two filters leave on the map. It sits here, not in the
              legend row, so that row keeps one line when a selection adds an entry. */}
          {data && (
            <span className="ml-auto font-mono text-2xs tabular-nums text-ink-500">
              표시 중인 거점 {markers.length}개, 구간 {lanes.length}개
            </span>
          )}
        </div>

        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">물류 네트워크를 불러오지 못했습니다. {error}</span>
            <button type="button" onClick={loadNetwork} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        {loading && !data && (
          <p className="flex items-center gap-2 text-sm text-ink-400">
            <span className="live-dot" aria-hidden /> 물류 네트워크를 불러오는 중
          </p>
        )}

        {data && (
          <div className="grid min-h-0 flex-1 gap-5 xl:grid-cols-[minmax(0,1fr)_380px] xl:grid-rows-[minmax(0,1fr)]">
            <section className="card flex h-[40rem] flex-col overflow-hidden xl:h-auto xl:min-h-0">
              <div className="relative min-h-0 flex-1">
                <div className="absolute inset-0 p-2">
                  <KoreaMapView
                    markers={markers}
                    lanes={lanes}
                    selectedMarkerId={selectedWh}
                    onMarkerClick={selectWarehouse}
                    showLanes={showLanes}
                    height="100%"
                  />
                </div>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-t border-ink-700 px-4 py-3">
                {markers.length > 0 ? (
                  <MarkerLegend types={MARKER_TYPES.filter((t) => typeFilter.has(t))} cold={hasColdSite} />
                ) : (
                  <span className="text-2xs text-ink-500">거점 유형을 하나 이상 선택하세요</span>
                )}
                {showLanes && lanes.length > 0 && (
                  <ul className="flex items-center gap-4 text-2xs text-ink-400">
                    <li className="flex items-center gap-2">
                      <span className="h-px w-5 bg-ink-500" aria-hidden /> 구간
                    </li>
                    {highlightedLanes > 0 && (
                      <li className="flex items-center gap-2">
                        <span className="h-0.5 w-5 bg-ink-100" aria-hidden /> 선택한 구간
                      </li>
                    )}
                  </ul>
                )}
              </div>
            </section>

            <aside className="card flex h-[40rem] flex-col overflow-hidden xl:h-auto xl:min-h-0">
              <div className="shrink-0 border-b border-ink-700 p-2">
                <div className="seg flex w-full" role="tablist" aria-label="오른쪽 패널">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === 'detail'}
                    onClick={() => setRightTab('detail')}
                    className="flex-1 justify-center"
                  >
                    거점과 운송사
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rightTab === 'chat'}
                    onClick={() => setRightTab('chat')}
                    className="flex-1 justify-center"
                  >
                    물류 도우미
                  </button>
                </div>
              </div>

              {/* Both panels stay mounted, so a conversation survives a look at
                  the other tab. */}
              <div role="tabpanel" hidden={rightTab !== 'chat'} className="min-h-0 flex-1 p-4">
                <LogisticsChatPanel />
              </div>

              <div
                role="tabpanel"
                hidden={rightTab !== 'detail'}
                className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4"
              >
                <section>
                  <div className="mb-2 flex items-baseline gap-2">
                    <h2 className="label">운송사</h2>
                    <span className="text-2xs text-ink-500">선택하면 그 운송사의 구간이 밝게 표시됩니다</span>
                  </div>
                  <ul className="flex flex-col gap-1">
                    {data.carriers.map((c) => {
                      const on = selectedCarrier === c.carrier_id;
                      return (
                        <li key={c.carrier_id}>
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() => toggleCarrier(c.carrier_id)}
                            className={`flex h-8 w-full items-center gap-3 rounded-md px-2 text-left text-xs transition-colors ${
                              on
                                ? 'bg-ink-800 text-ink-100 ring-1 ring-inset ring-ink-600'
                                : 'text-ink-300 hover:bg-ink-800 hover:text-ink-100'
                            }`}
                          >
                            <span className="min-w-0 flex-1 truncate">{c.name_ko}</span>
                            <span className="shrink-0 text-ink-500">{CARRIER_MODE[c.mode] ?? c.mode}</span>
                            <span className="w-14 shrink-0 text-right font-mono text-2xs tabular-nums text-ink-500">
                              구간 {routesByCarrier.get(c.carrier_id) ?? 0}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>

                <section className="border-t border-ink-700 pt-4">
                  <div className="mb-2 flex min-h-6 items-center gap-2">
                    <h2 className="label">선택한 거점</h2>
                    {selectedWh && (
                      <button
                        type="button"
                        onClick={() => selectWarehouse(null)}
                        className="btn btn-sm btn-ghost -mr-2 ml-auto"
                      >
                        <X strokeWidth={1.5} aria-hidden /> 선택 해제
                      </button>
                    )}
                  </div>

                  {!selectedWh && (
                    <div className="space-y-3">
                      <p className="text-xs leading-5 text-ink-500">
                        지도에서 거점을 누르면 입출고 구간 수, 최근 출하, 보유 재고가 여기에 표시되고 연결된 구간이 지도에서 밝아집니다
                      </p>
                      <button type="button" onClick={() => setRightTab('chat')} className="btn btn-sm btn-secondary">
                        물류 도우미에게 질문
                      </button>
                    </div>
                  )}

                  {selectedWh && detailLoading && (
                    <p className="flex items-center gap-2 text-xs text-ink-500">
                      <span className="live-dot" aria-hidden /> 거점 정보를 불러오는 중
                    </p>
                  )}

                  {selectedWh && detailError && (
                    <div className="notice notice-bad flex items-center gap-3" role="alert">
                      <span className="min-w-0 flex-1 break-words">거점 정보를 불러오지 못했습니다. {detailError}</span>
                      <button
                        type="button"
                        onClick={() => loadDetail(selectedWh)}
                        className="btn btn-sm btn-secondary shrink-0"
                      >
                        다시 시도
                      </button>
                    </div>
                  )}

                  {detail && <WarehouseDetail detail={detail} inventory={inventory} />}
                </section>
              </div>
            </aside>
          </div>
        )}
      </div>
    </>
  );
}

function WarehouseDetail({
  detail, inventory,
}: {
  detail: api.WarehouseDetailResponse;
  inventory: api.InventoryListResponse | null;
}) {
  const shipments = detail.recent_shipments;
  const rows = inventory?.rows ?? [];

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-ink-100">{detail.name_ko}</span>
          <span className="sku-tag shrink-0">{detail.wh_id}</span>
        </div>
        <div className="mt-1 text-xs text-ink-400">
          {MARKER_TYPE_LABEL[detail.type] ?? detail.type}, {detail.region_name_ko || detail.region_code}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-400">
          <span className="tabular-nums">용량 {fmtInt(detail.capacity_pallets)}팔레트</span>
          {detail.cold_chain && <span className="badge">콜드체인</span>}
          {detail.operator_label && <span>운영 {detail.operator_label}</span>}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-2">
        <div className="rounded-md border border-ink-700 bg-ink-800 px-3 py-2">
          <dt className="text-2xs text-ink-500">입고 구간</dt>
          <dd className="font-mono text-sm tabular-nums text-ink-100">{detail.inbound_routes.length}</dd>
        </div>
        <div className="rounded-md border border-ink-700 bg-ink-800 px-3 py-2">
          <dt className="text-2xs text-ink-500">출고 구간</dt>
          <dd className="font-mono text-sm tabular-nums text-ink-100">{detail.outbound_routes.length}</dd>
        </div>
      </dl>

      <div>
        <div className="mb-2 flex items-baseline gap-2">
          <h3 className="label">최근 출하</h3>
          <span className="font-mono text-2xs tabular-nums text-ink-500">
            {shipments.length > SHIPMENTS_SHOWN
              ? `${shipments.length}건 중 ${SHIPMENTS_SHOWN}건`
              : `${shipments.length}건`}
          </span>
        </div>
        {shipments.length === 0 ? (
          <p className="text-xs text-ink-500">이 거점을 지나는 출하가 없습니다</p>
        ) : (
          <ul>
            {shipments.slice(0, SHIPMENTS_SHOWN).map((s) => {
              const status = SHIPMENT_STATUS[String(s.status)] ?? { label: String(s.status), className: 'badge' };
              return (
                <li
                  key={s.shipment_id}
                  className="flex h-8 items-center gap-2 border-t border-ink-700 first:border-t-0"
                >
                  <span className="sku-tag">{s.shipment_id}</span>
                  <span className={status.className}>{status.label}</span>
                  <span className="ml-auto font-mono text-2xs tabular-nums text-ink-500">
                    {String(s.dispatched_at ?? '').slice(5)}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {rows.length > 0 && inventory && (
        <div>
          <div className="mb-2 flex items-baseline gap-2">
            <h3 className="label">보유 재고</h3>
            <span className="font-mono text-2xs tabular-nums text-ink-500">
              보유량 상위 SKU {fmtInt(inventory.total_skus)}개, {fmtInt(inventory.total_pallets)}팔레트
            </span>
          </div>
          <ul className="space-y-3">
            {rows.slice(0, INVENTORY_SHOWN).map((r) => {
              const usage = r.capacity_pallets > 0
                ? Math.min(100, Math.round((r.on_hand_pallets / r.capacity_pallets) * 100))
                : 0;
              return (
                <li key={r.inv_id}>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="min-w-0 flex-1 truncate text-ink-100" title={r.sku_id}>
                      {r.sku_name_ko || r.sku_id}
                    </span>
                    {r.temperature === 'cold' && <span className="shrink-0 text-2xs text-ink-500">냉장</span>}
                    <span className="shrink-0 font-mono text-2xs tabular-nums text-ink-300">
                      {fmtInt(r.on_hand_pallets)}팔레트
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2">
                    <div className="meter flex-1" title={`적재 한도 ${fmtInt(r.capacity_pallets)}팔레트의 ${usage}%`}>
                      <span style={{ width: `${usage}%` }} />
                    </div>
                    <span className="w-9 shrink-0 text-right font-mono text-2xs tabular-nums text-ink-500">{usage}%</span>
                    <span className="w-16 shrink-0 text-right font-mono text-2xs tabular-nums text-ink-500">
                      {fmtDecimal(r.days_of_cover, 1)}일분
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
