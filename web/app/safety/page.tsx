'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import { Search } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { fmtInt } from '@/lib/format';
import { SAFETY_QUERY_MAX } from '@/lib/input-limits';
import { useLatestRequest } from '@/lib/use-latest-request';

// Cytoscape imports browser-only globals; load client-side only.
const CytoscapeView = dynamic(
  () => import('@/components/graph/CytoscapeView').then((m) => m.CytoscapeView),
  { ssr: false },
);

const SAMPLES = [
  '임산부가 사용해도 안전한 화장품',
  '4세 아이가 먹어도 되는 글루텐프리 간식',
  '비건 라이프스타일 위반 제품 검사',
  '민감성 피부에 위험한 성분 함유 제품',
  '당뇨 관리에 부적합한 고당류 제품',
];

type Domain = '' | 'beauty' | 'grocery';

const DOMAINS: { value: Domain; label: string }[] = [
  { value: '', label: '전체' },
  { value: 'beauty', label: '화장품' },
  { value: 'grocery', label: '식품' },
];

/** A check is asked either by profile or by a free-text question. */
type Ask = { profile_id?: string; q?: string };

// The graph stays in view while the product lists scroll.
const GRAPH_HEIGHT = 'min(600px, calc(100vh - 12rem))';

/** Violating ingredient ids shown per product before "외 N개". */
const VIOLATION_PREVIEW = 5;

export default function SafetyPage() {
  const [profiles, setProfiles] = useState<api.SafetyProfile[]>([]);
  const [profilesError, setProfilesError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [domain, setDomain] = useState<Domain>('');
  const [profileId, setProfileId] = useState<string | null>(null);
  const [result, setResult] = useState<api.SafetyCheckResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The check the current result or error belongs to — for retry and for
  // re-running when the domain filter changes.
  const [last, setLast] = useState<Ask | null>(null);
  const beginProfiles = useLatestRequest();
  const beginCheck = useLatestRequest();

  const loadProfiles = useCallback(async () => {
    const isLatest = beginProfiles();
    setProfilesError(null);
    try {
      const r = await api.listSafetyProfiles();
      if (isLatest()) setProfiles(r.items);
    } catch (e) {
      if (isLatest()) setProfilesError(e instanceof Error ? e.message : String(e));
    }
  }, [beginProfiles]);

  useEffect(() => { loadProfiles(); }, [loadProfiles]);

  async function run(ask: Ask, dom: Domain = domain) {
    // Profiles, samples and the domain filter stay enabled while a check runs;
    // only the newest answer lands.
    const isLatest = beginCheck();
    setLast(ask);
    if (ask.q) setQ(ask.q);
    setProfileId(ask.profile_id ?? null);
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.safetyCheck({ ...ask, domain: dom || undefined, top_k: 12 });
      if (!isLatest()) return;
      setResult(r);
      // A question resolves to a profile on the server; show which one.
      setProfileId(r.profile_id);
    } catch (e) {
      if (isLatest()) setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (isLatest()) setLoading(false);
    }
  }

  function pickDomain(next: Domain) {
    setDomain(next);
    // The filter applies to the check on screen, not only to the next one.
    if (last && next !== domain) run(last, next);
  }

  // The matched concerns are what the graph is about.
  const anchorIds = useMemo(
    () => (result?.subgraph.nodes ?? [])
      .filter((n) => n.data.label === 'Concern')
      .map((n) => n.data.id),
    [result],
  );

  return (
    <>
      <PageHeader
        code="E"
        title="안전성 렌즈"
        meta="Concern의 AVOIDS_INGREDIENT 성분 포함 여부로 분류, 질문의 프로필은 키워드로 찾고 없으면 Sonnet 5.5가 고름"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="label">제품 범위</span>
          <div className="seg" role="group" aria-label="제품 범위">
            {DOMAINS.map((d) => (
              <button
                key={d.value}
                type="button"
                aria-pressed={domain === d.value}
                onClick={() => pickDomain(d.value)}
              >
                {d.label}
              </button>
            ))}
          </div>
          <span className="text-2xs text-ink-500">
            전체로 두면 질문에 든 단어(화장품, 간식 등)로 범위를 정합니다
          </span>
        </div>

        {profilesError ? (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">프로필 목록을 불러오지 못했습니다. {profilesError}</span>
            <button type="button" onClick={loadProfiles} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <span className="label mr-1">대상 프로필</span>
            {profiles.map((p) => (
              <button
                key={p.id}
                type="button"
                title={p.desc}
                aria-pressed={profileId === p.id}
                onClick={() => run({ profile_id: p.id })}
                className="chip chip-inline aria-pressed:border-ink-500 aria-pressed:bg-ink-800"
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        <form onSubmit={(e) => { e.preventDefault(); if (q.trim()) run({ q: q.trim() }); }} className="flex gap-2">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
              strokeWidth={1.5}
              aria-hidden
            />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              maxLength={SAFETY_QUERY_MAX}
              placeholder="누가 쓰는 어떤 제품인지 문장으로 입력"
              aria-label="안전성 질문"
              className="field pl-9"
            />
          </div>
          <button type="submit" disabled={!q.trim()} className="btn btn-primary">
            검사
          </button>
        </form>

        <div className="flex flex-wrap gap-2">
          {SAMPLES.map((s) => (
            <button key={s} type="button" onClick={() => run({ q: s })} className="chip chip-inline">
              {s}
            </button>
          ))}
        </div>

        {loading && (
          <p className="flex items-center gap-2 text-xs text-ink-400">
            <span className="live-dot" aria-hidden /> 검사 중
          </p>
        )}

        {error && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">검사하지 못했습니다. {error}</span>
            {last && (
              <button type="button" onClick={() => run(last)} className="btn btn-sm btn-secondary shrink-0">
                다시 시도
              </button>
            )}
          </div>
        )}

        {!result && !loading && !error && (
          <p className="notice">
            대상 프로필을 고르거나 질문을 입력하면 피해야 할 성분이 든 제품과 그렇지 않은 제품을 나눠 보여줍니다
          </p>
        )}

        {result && (
          <div className="grid gap-6 xl:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-5">
              <article className="card p-5">
                <div className="label">적용한 프로필</div>
                <h2 className="mt-1 text-base font-medium text-ink-100">{result.profile_label}</h2>
                <p className="mt-2 text-sm leading-6 text-ink-300">{result.profile_desc}</p>
                <p className="mt-3 text-xs leading-5 text-ink-400">{result.summary_ko}</p>
                {result.matched_concerns.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1">
                    {result.matched_concerns.map((c, i) => (
                      <span key={String(c.concern_id ?? i)} className="badge">
                        {String(c.name_ko ?? c.concern_id)}
                      </span>
                    ))}
                  </div>
                )}
              </article>

              <section>
                <div className="mb-3 flex items-baseline gap-2">
                  <h3 className="label">안전 후보</h3>
                  <span className="font-mono text-2xs text-ink-500">
                    {fmtInt(result.safe.length)}건, 피해야 할 성분 없음
                  </span>
                </div>
                {result.safe.length === 0 ? (
                  <p className="notice">조건에 맞는 안전 후보가 없습니다</p>
                ) : (
                  <ul className="card divide-y divide-ink-700">
                    {result.safe.map((p) => (
                      <li key={p.sku_id} className="flex items-center gap-3 px-4 py-2">
                        <span className="sku-tag shrink-0">{p.sku_id}</span>
                        <span className="min-w-0 flex-1 truncate text-sm text-ink-100" title={p.name}>{p.name}</span>
                        <span className="shrink-0 font-mono text-2xs text-ink-400 tabular-nums">
                          우려사항 {fmtInt(p.matched_concerns.length)}개 대응
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section>
                <div className="mb-3 flex items-baseline gap-2">
                  <h3 className="label">위반 후보</h3>
                  <span className="font-mono text-2xs text-ink-500">
                    {fmtInt(result.violating.length)}건, 피해야 할 성분 포함
                  </span>
                </div>
                {result.violating.length === 0 ? (
                  <p className="notice">피해야 할 성분이 든 제품이 없습니다</p>
                ) : (
                  <ul className="card divide-y divide-ink-700">
                    {result.violating.map((p) => (
                      <li key={p.sku_id} className="px-4 py-3">
                        <div className="flex items-center gap-3">
                          <span className="sku-tag shrink-0">{p.sku_id}</span>
                          <span className="min-w-0 flex-1 truncate text-sm text-ink-100" title={p.name}>{p.name}</span>
                          <span className="badge badge-bad shrink-0">위반 {fmtInt(p.violations.length)}건</span>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-1">
                          {p.violations.slice(0, VIOLATION_PREVIEW).map((id) => (
                            <span key={id} className="sku-tag">{id}</span>
                          ))}
                          {p.violations.length > VIOLATION_PREVIEW && (
                            <span className="text-2xs text-ink-500">
                              외 {fmtInt(p.violations.length - VIOLATION_PREVIEW)}개
                            </span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <section className="min-w-0 xl:sticky xl:top-20 xl:self-start">
              <div className="mb-3 flex items-baseline gap-2">
                <h2 className="label">우려사항과 후보 제품</h2>
                <span className="font-mono text-2xs text-ink-500">
                  노드 {fmtInt(result.subgraph.nodes.length)}개
                </span>
              </div>
              {result.subgraph.nodes.length > 0 ? (
                <CytoscapeView graph={result.subgraph} anchorIds={anchorIds} height={GRAPH_HEIGHT} />
              ) : (
                <p className="notice">이 결과에는 그래프가 없습니다</p>
              )}
            </section>
          </div>
        )}
      </div>
    </>
  );
}
