'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import * as api from '@/lib/api-client';
import { KpiStrip } from '@/components/KpiStrip';
import { PageHeader } from '@/components/PageHeader';
// The heatmap uses the same five-step scale as the maps, so a share reads the
// same on both.
import { ScaleLegend, fillFor } from '@/components/map/KoreaMapView';
import { fmtDecimal, fmtInt, fmtManwon, fmtPct } from '@/lib/format';
import { useLatestRequest } from '@/lib/use-latest-request';

const CHANNELS = ['kakao', 'push', 'email', 'sms', 'visit'] as const;

const CHANNEL_LABEL: Record<string, string> = {
  kakao: '카카오톡',
  push: '앱 푸시',
  email: '이메일',
  sms: 'SMS',
  visit: '매장 방문',
};

function fmtRoi(roi: number): string {
  return `${fmtDecimal(roi)}배`;
}

/** A campaign or channel that returned less LTV than it cost is the only one
 *  flagged. The class goes on a span inside the cell: `.table td` sets its own
 *  colour with a selector that outranks a utility class on the cell. */
function roiClass(roi: number): string {
  return roi < 1 ? 'text-bad' : 'text-ink-100';
}

export default function AcquisitionPage() {
  const [data, setData] = useState<api.AcquisitionDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const begin = useLatestRequest();

  const load = useCallback(async () => {
    const isLatest = begin();
    setLoading(true);
    setError(null);
    try {
      const d = await api.acquisitionDashboard();
      if (isLatest()) setData(d);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : '요청에 실패했습니다');
    } finally {
      if (isLatest()) setLoading(false);
    }
  }, [begin]);

  useEffect(() => { load(); }, [load]);

  // One row per persona, one cell per channel.
  const personaRows = useMemo(() => {
    const byPersona = new Map<string, { label: string; cells: Record<string, api.PersonaChannelCell> }>();
    for (const c of data?.persona_channel_matrix ?? []) {
      if (!byPersona.has(c.persona_id)) byPersona.set(c.persona_id, { label: c.persona_label_ko, cells: {} });
      byPersona.get(c.persona_id)!.cells[c.channel] = c;
    }
    return Array.from(byPersona.entries()).map(([persona_id, v]) => ({ persona_id, ...v }));
  }, [data]);

  // The scale ends at the best cell, so the steps spread over the matrix.
  const maxRate = useMemo(
    () => Math.max(0, ...(data?.persona_channel_matrix ?? []).filter((c) => c.sent > 0).map((c) => c.response_rate)),
    [data],
  );

  const s = data?.summary;

  return (
    <>
      <PageHeader
        code="J"
        title="확보 채널 ROI"
        meta="Neptune 캠페인과 터치포인트, 응답한 회원을 확보로 귀속, ROI는 확보 회원 LTV 합계를 캠페인 비용으로 나눈 값"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">대시보드를 불러오지 못했습니다. {error}</span>
            <button type="button" onClick={load} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        <KpiStrip
          kpis={[
            { label: '확보 캠페인', value: s ? `${fmtInt(s.total_campaigns)}개` : '-' },
            { label: '총 집행 비용', value: s ? fmtManwon(s.total_cost_krw) : '-' },
            {
              label: '확보 회원',
              value: s ? `${fmtInt(s.total_attributed_members)}명` : '-',
              delta: s ? '캠페인별 응답 회원의 합계' : undefined,
            },
            {
              label: '통합 ROI',
              value: s ? fmtRoi(s.blended_roi) : '-',
              delta: s ? `확보 LTV ${fmtManwon(s.total_attributed_ltv_krw)}` : undefined,
            },
          ]}
        />

        {s?.best_channel && (
          <p className="text-xs text-ink-400">
            ROI가 가장 높은 채널은{' '}
            <span className="text-ink-100">{CHANNEL_LABEL[s.best_channel] ?? s.best_channel}</span>,{' '}
            <span className="font-mono tabular-nums text-ink-100">{fmtRoi(s.best_channel_roi)}</span>
          </p>
        )}

        {loading && !data && (
          <p className="flex items-center gap-2 text-xs text-ink-400">
            <span className="live-dot" aria-hidden /> 불러오는 중
          </p>
        )}

        {data && (
          <>
            <Panel title="페르소나별 채널 응답률" caption="확보, 유지, 윈백 캠페인 전체의 터치포인트 기준">
              {personaRows.length === 0 ? (
                <p className="text-xs text-ink-500">터치포인트가 있는 페르소나가 없습니다</p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="table">
                      <thead>
                        <tr>
                          <th>페르소나</th>
                          {CHANNELS.map((c) => (
                            <th key={c} className="num">{CHANNEL_LABEL[c]}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {personaRows.map((row) => (
                          <tr key={row.persona_id}>
                            <td>{row.label || row.persona_id}</td>
                            {CHANNELS.map((c) => {
                              const cell = row.cells[c];
                              if (!cell || cell.sent === 0) {
                                return <td key={c} className="num"><span className="text-ink-500">-</span></td>;
                              }
                              const share = maxRate > 0 ? cell.response_rate / maxRate : 0;
                              return (
                                <td
                                  key={c}
                                  className="num tabular-nums"
                                  style={{ backgroundColor: fillFor(share) }}
                                  title={`응답 ${fmtInt(cell.responded)}건, 발송 ${fmtInt(cell.sent)}건`}
                                >
                                  {/* The two lightest steps of the scale need dark text. */}
                                  <span className={share >= 0.6 ? 'text-ink-975' : undefined}>
                                    {fmtPct(cell.response_rate)}
                                  </span>
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
                    <ScaleLegend label="응답률" low="0%" high={fmtPct(maxRate)} />
                    <span className="text-2xs text-ink-500">
                      셀에 마우스를 올리면 응답 수와 발송 수가 표시됩니다
                    </span>
                  </div>
                </>
              )}
            </Panel>

            <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <Panel title="채널별 ROI" caption="확보 캠페인만 집계">
                {data.channels.length === 0 ? (
                  <p className="text-xs text-ink-500">확보 캠페인이 없습니다</p>
                ) : (
                  <table className="table">
                    <thead>
                      <tr>
                        <th>채널</th>
                        <th className="num">발송</th>
                        <th className="num">응답률</th>
                        <th className="num">확보 LTV</th>
                        <th className="num">ROI</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.channels.map((c) => (
                        <tr key={c.channel}>
                          <td>{CHANNEL_LABEL[c.channel] ?? c.channel}</td>
                          <td className="num tabular-nums">{fmtInt(c.sent)}</td>
                          <td className="num tabular-nums">{fmtPct(c.response_rate)}</td>
                          <td className="num tabular-nums">{fmtManwon(c.attributed_ltv_krw)}</td>
                          <td className="num tabular-nums"><span className={roiClass(c.roi)}>{fmtRoi(c.roi)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </Panel>

              <Panel title="캠페인별 ROI" caption="확보 LTV가 큰 순">
                {data.campaigns.length === 0 ? (
                  <p className="text-xs text-ink-500">확보 캠페인이 없습니다</p>
                ) : (
                  <div className="max-h-80 overflow-y-auto">
                    <table className="table">
                      <thead>
                        <tr>
                          <th className="sticky top-0 bg-ink-900">캠페인</th>
                          <th className="num sticky top-0 bg-ink-900">비용</th>
                          <th className="num sticky top-0 bg-ink-900">확보 회원</th>
                          <th className="num sticky top-0 bg-ink-900">확보 LTV</th>
                          <th className="num sticky top-0 bg-ink-900">ROI</th>
                        </tr>
                      </thead>
                      <tbody>
                        {data.campaigns.map((c) => (
                          <tr key={c.campaign_id}>
                            <td>
                              <div className="text-ink-100">{c.name_ko}</div>
                              <div className="mt-1 flex flex-wrap items-center gap-2 text-2xs text-ink-500">
                                <span>{CHANNEL_LABEL[c.channel] ?? c.channel}</span>
                                {c.target_persona_ids.length === 1 && (
                                  <span className="sku-tag">{c.target_persona_ids[0]}</span>
                                )}
                                {c.target_persona_ids.length > 1 && (
                                  <span title={c.target_persona_ids.join(', ')}>
                                    대상 페르소나 {c.target_persona_ids.length}개
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="num tabular-nums">{fmtManwon(c.cost_krw)}</td>
                            <td className="num tabular-nums">{fmtInt(c.attributed_members)}명</td>
                            <td className="num tabular-nums">{fmtManwon(c.attributed_ltv_krw)}</td>
                            <td className="num tabular-nums"><span className={roiClass(c.roi)}>{fmtRoi(c.roi)}</span></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
            </section>
          </>
        )}
      </div>
    </>
  );
}

function Panel({ title, caption, children }: {
  title: string;
  /** One quiet line after the title: what the panel counts. */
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
