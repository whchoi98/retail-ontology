'use client';

import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { fmtDecimal, fmtInt, fmtWon } from '@/lib/format';
import { PRICE_QUERY_MAX } from '@/lib/input-limits';
import { useActivePersona } from '@/lib/persona-context';
import { useLatestRequest } from '@/lib/use-latest-request';

const SAMPLES = [
  '시카 진정 크림',
  '임산부도 안전한 비건 토너',
  '운동 후 단백질 25g 이상 음료',
  '글루텐프리 어린이 간식',
  '캠핑가서 먹기 좋은 간편식',
  '바쿠치올 안티에이징 세럼',
  '저칼로리 도시락',
  '프로폴리스 면역 보충제',
];

const DOMAIN_LABEL: Record<string, string> = { beauty: '화장품', grocery: '식품' };

/** The API joins the reasons for its pick with a middot; show them as a list. */
function reasonText(reason: string | null | undefined): string {
  return (reason ?? '').split(' · ').join(', ');
}

function ChannelCell({ ch, best }: { ch: api.ChannelPrice; best: boolean }) {
  const discounted = ch.in_stock && ch.discount_pct > 0;
  return (
    <div
      className={[
        'rounded-md border p-3',
        best ? 'border-ink-400 bg-ink-800' : 'border-ink-700 bg-ink-800',
        ch.in_stock ? '' : 'opacity-60',
      ].join(' ')}
    >
      <div className="mb-2 flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm text-ink-100">{ch.channel_name_ko}</span>
        {best && <span className="badge shrink-0">추천</span>}
        {!ch.available && <span className="badge shrink-0">미입점</span>}
        {ch.available && !ch.in_stock && <span className="badge badge-warn shrink-0">재고 없음</span>}
      </div>
      <div className="font-mono tabular-nums">
        {/* The line is kept when there is no discount so the four cells stay one height. */}
        <div className="h-4 text-2xs text-ink-500">
          {discounted && (
            <>
              <span className="line-through">{fmtWon(ch.list_price_krw)}</span>
              <span className="ml-2">{fmtInt(ch.discount_pct)}% 할인</span>
            </>
          )}
        </div>
        {/* A channel that does not carry the SKU has no price to show. */}
        <div className="text-base leading-6 text-ink-100">
          {ch.available ? fmtWon(discounted ? ch.final_price_krw : ch.list_price_krw) : '-'}
        </div>
        <div className="mt-2 flex items-center gap-3 text-2xs text-ink-500">
          <span>점수 {fmtDecimal(ch.score)}</span>
          {ch.persona_bonus > 0 && <span>선호 채널 가점 {fmtDecimal(ch.persona_bonus)}</span>}
        </div>
      </div>
    </div>
  );
}

export default function PriceComparePage() {
  const { active: activePersona } = useActivePersona();
  const [q, setQ] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<api.PriceCompareResponse | null>(null);
  // The query the current result or error belongs to — the retry target.
  const [lastQuery, setLastQuery] = useState('');
  const begin = useLatestRequest();

  async function run(raw: string, opts: { keepInput?: boolean } = {}) {
    const query = raw.trim();
    if (!query) return;
    // Samples stay enabled while a comparison runs; only the newest answer lands.
    const isLatest = begin();
    if (!opts.keepInput) setQ(query);
    setLastQuery(query);
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const res = await api.priceCompare(query, { topK: 3, persona: activePersona?.id });
      if (isLatest()) setResult(res);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }

  // The persona weights the channel ranking, so a persona switch re-runs the
  // comparison on screen. `run` is the closure of this render and already sees
  // the new persona; the text being typed is left alone.
  useEffect(() => {
    if (lastQuery) run(lastQuery, { keepInput: true });
    // Only the persona is watched: `run` and `lastQuery` change on every search.
  }, [activePersona?.id]);

  return (
    <>
      <PageHeader
        code="G"
        title="가격·가용성 비교"
        meta="의미 검색 상위 SKU 3개, 채널 4곳, 입점 여부는 AVAILABLE_IN 관계, 가격과 재고는 합성 값"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <form onSubmit={(e) => { e.preventDefault(); run(q); }} className="flex gap-2">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
              strokeWidth={1.5}
              aria-hidden
            />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              maxLength={PRICE_QUERY_MAX}
              placeholder="비교할 상품을 문장으로 입력"
              aria-label="비교할 상품"
              className="field pl-9"
            />
          </div>
          <button type="submit" disabled={!q.trim()} className="btn btn-primary">
            비교
          </button>
        </form>

        <div className="flex flex-wrap gap-2">
          {SAMPLES.map((s) => (
            <button key={s} type="button" onClick={() => run(s)} className="chip chip-inline">
              {s}
            </button>
          ))}
        </div>

        {loading && (
          <p className="flex items-center gap-2 text-xs text-ink-400">
            <span className="live-dot" aria-hidden /> 상품을 찾고 채널별 가격을 계산하는 중
          </p>
        )}

        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">비교하지 못했습니다. {error}</span>
            <button type="button" onClick={() => run(lastQuery)} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        {!result && !loading && !error && (
          <p className="notice">
            상품을 입력하면 CU 편의점, 이마트, 올리브영, 마켓컬리의 가격과 재고를 나란히 비교합니다
          </p>
        )}

        {result && result.candidates.length === 0 && (
          <p className="notice">
            「{result.query_echo}」에 맞는 상품을 찾지 못했습니다. 다른 표현으로 입력해 보세요.
          </p>
        )}

        {result && result.candidates.length > 0 && (
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1 text-2xs leading-4 text-ink-500">
              <p>
                {result.persona_label
                  ? <>선호 채널 가점을 적용한 페르소나: <span className="text-ink-200">{result.persona_label}</span></>
                  : '오른쪽 위에서 페르소나를 고르면 그 페르소나의 선호 채널이 점수에 반영됩니다'}
              </p>
              <p>
                점수는 기준가보다 싼 정도 70%와 선호 채널 가점 30%의 합이고, 재고가 없는 채널은 0점입니다.
                채널별 가격, 할인율, 재고는 데모용 합성 값입니다.
              </p>
            </div>

            {result.candidates.map((c) => {
              const best = c.channels.find((ch) => ch.channel_id === c.best_channel_id);
              return (
                <article key={c.sku_id} className="card p-5">
                  <div className="mb-4 flex flex-wrap items-start gap-4">
                    <div className="min-w-0 flex-1">
                      <h2 className="truncate text-base font-medium text-ink-100" title={c.name}>{c.name}</h2>
                      <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-ink-400">
                        <span className="sku-tag">{c.sku_id}</span>
                        {c.domain && <span>{DOMAIN_LABEL[c.domain] ?? c.domain}</span>}
                        <span className="font-mono tabular-nums">기준가 {fmtWon(c.base_price_krw)}</span>
                      </div>
                    </div>
                    {best ? (
                      <div className="max-w-full text-right">
                        <div className="text-sm text-ink-100">추천 채널 {best.channel_name_ko}</div>
                        <div className="mt-1 text-2xs text-ink-500">{reasonText(c.best_channel_reason)}</div>
                      </div>
                    ) : c.best_channel_reason ? (
                      <span className="badge badge-warn">{reasonText(c.best_channel_reason)}</span>
                    ) : null}
                  </div>

                  <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                    {c.channels.map((ch) => (
                      <ChannelCell key={ch.channel_id} ch={ch} best={ch.channel_id === c.best_channel_id} />
                    ))}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
