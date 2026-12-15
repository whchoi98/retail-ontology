'use client';

// Guided tour — a multi-step dialog that walks through scenarios A to M.
// Opened by the button next to the persona switch; shown once on the first
// ever visit (localStorage gate). Each step names only what the scenario's
// page and API do; keep the copy in step with them.

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronLeft, ChevronRight, Play, X } from 'lucide-react';

const STORAGE_KEY = 'ontology-retail.tour-seen';

type Step = {
  badge: string;
  ko: string;
  href: string;
  /** What this scenario shows. */
  pitch: string;
  /** What to try first. */
  try_it: string;
  /** What it runs on. */
  tech: string;
};

const STEPS: Step[] = [
  {
    badge: '시작',
    ko: '가이드 투어',
    href: '/',
    pitch: '한국 리테일·CPG 데이터를 하나의 지식 그래프로 연결한 데모입니다. 시나리오 13개를 차례로 소개합니다. 단계마다 "이 화면 열기"로 화면을 살펴본 뒤 가이드 버튼으로 돌아오면 됩니다.',
    try_it: '오른쪽 위에서 페르소나를 먼저 고르면 가격 비교, 이탈 위험과 등급 상승 지도, 커버리지, VIP 화면이 그 페르소나 기준으로 동작합니다.',
    tech: 'Next.js, FastAPI, Bedrock Sonnet 5.5, AgentCore Memory, Neptune, OpenSearch Serverless',
  },
  {
    badge: 'A',
    ko: '의미 검색',
    href: '/search',
    pitch: '한국어 문장으로 상품을 찾습니다. Nori BM25 결과와 Cohere embed-v4 벡터 결과를 RRF로 합쳐 순위를 정하고, 찾은 상품의 1-hop 관계를 그래프로 보여 줍니다.',
    try_it: '예시 질문 하나를 누르면 검색 단계가 순서대로 표시되고, 결과 목록 옆에 상품과 성분, 관심사의 관계 그래프가 나타납니다.',
    tech: 'OpenSearch Serverless BM25 + KNN, RRF 융합, Neptune 1-hop',
  },
  {
    badge: 'B',
    ko: '대화형 에이전트',
    href: '/chat',
    pitch: '질문을 받으면 에이전트가 도구 7개(의미 검색, 지식 기반 조회, 그래프 조회, 기억 조회, 가까운 물류센터, 최단 경로, 재고 조회) 중에서 골라 호출합니다. 입력과 응답에는 Guardrails를 적용합니다.',
    try_it: '추천 질문 하나를 누르면 오른쪽에 도구 호출이 순서대로 기록됩니다. 답변이 길면 중단 버튼으로 멈출 수 있고, 대화 기록은 MD와 PDF로 저장합니다.',
    tech: 'Bedrock Converse, AgentCore Memory, Guardrails, 도구 7개',
  },
  {
    badge: 'C',
    ko: 'MD 인사이트',
    href: '/insights',
    pitch: 'Neptune에서 트렌드와 연결된 성분을 집계하고 Sonnet 5.5가 MD 관점의 요약을 스트리밍합니다. 집계 결과는 트렌드별 연결 성분 수 막대로 함께 보여 줍니다.',
    try_it: '예시 질문을 누르면 진행 단계와 요약이 차례로 표시되고 막대가 이어서 나타납니다. 요약이 길면 중단 버튼으로 멈출 수 있습니다.',
    tech: 'Neptune openCypher 집계, Bedrock Converse Stream',
  },
  {
    badge: 'D',
    ko: '페르소나 매칭',
    href: '/match',
    pitch: '페르소나의 관심사(HAS_CONCERN)에서 출발해 선호 성분과 회피 성분으로 상품에 점수를 매깁니다.',
    try_it: '목록에서 페르소나 하나를 고르면 관심사, 선호 성분과 회피 성분, 추천 상품, 회피 성분이 든 상품이 함께 표시됩니다.',
    tech: 'Neptune 그래프 탐색, 관심사 가중 점수',
  },
  {
    badge: 'E',
    ko: '안전성 렌즈',
    href: '/safety',
    pitch: '임산부, 어린이, 글루텐프리 같은 안전 프로파일을 기준으로 회피 성분(AVOIDS_INGREDIENT)이 들어 있는 상품을 가려냅니다.',
    try_it: '프로파일을 고르거나 "임산부가 피해야 할 성분"처럼 문장으로 물어보면 위반 성분이 있는 상품과 안전한 상품이 나뉘어 표시됩니다.',
    tech: 'Neptune AVOIDS_INGREDIENT 경로, 키워드 매칭 후 Sonnet 5.5 프로파일 분류',
  },
  {
    badge: 'F',
    ko: '대체재 추천',
    href: '/substitute',
    pitch: '상품 하나를 기준으로 같은 카테고리에서 성분과 관심사가 겹치는 다른 브랜드 상품을 가격 차이와 함께 제안합니다.',
    try_it: '왼쪽 목록에서 상품을 고르면 대체 후보와 겹치는 성분 수, 관심사 수, 가격 차이가 표시됩니다.',
    tech: 'Neptune 카테고리, 성분, 관심사 겹침 점수',
  },
  {
    badge: 'G',
    ko: '가격·가용성 비교',
    href: '/price',
    pitch: '문장으로 찾은 상품을 CU 편의점, 이마트, 올리브영, 마켓컬리 네 채널의 가격, 할인, 재고로 비교합니다. 페르소나가 선호하는 채널에는 가중치가 붙습니다.',
    try_it: '페르소나를 "임산부"로 두고 "비건 토너 추천"을 검색하면 채널별 가격표에서 추천 채널이 표시됩니다.',
    tech: 'Neptune AVAILABLE_IN, 채널별 가격 합성, 페르소나 채널 가중치',
  },
  {
    badge: 'H',
    ko: '물류 네트워크',
    href: '/logistics',
    pitch: '제조사 DC, 3PL 허브, 채널 RDC, 라스트마일 거점과 그 사이 운송 구간을 한국 지도에 표시합니다. 배송 완료율과 주요 이벤트 같은 지표가 함께 나옵니다.',
    try_it: '지도에서 거점을 누르면 재고, 최근 출하와 연결 구간이 표시되고 운송사를 고르면 그 운송사의 구간이 밝아집니다. 물류 도우미 탭에서 "부산에서 가장 가까운 물류센터"처럼 물어볼 수 있습니다.',
    tech: 'Neptune Warehouse, Route, Shipment, Inventory, 에이전트 물류 도구',
  },
  {
    badge: 'I',
    ko: '이탈 위험 진단',
    href: '/churn',
    pitch: '합성 회원 1,000명의 RFM 기반 이탈 위험을 집계합니다. 위험이 높은 회원을 고르면 관계 그래프와 추천 캠페인이 표시됩니다.',
    try_it: '위험 회원 목록에서 한 명을 누르면 그 회원의 그래프, 최근 거래, 추천 캠페인이 표시됩니다. 지도 보기에서는 시도별 평균 위험을 볼 수 있습니다.',
    tech: 'Neptune Member, MembershipTier, Persona, Touchpoint, Campaign 집계',
  },
  {
    badge: 'J',
    ko: '확보 채널 ROI',
    href: '/acquisition',
    pitch: '확보 캠페인의 비용과 확보 회원 LTV로 ROI를 계산하고, 페르소나와 채널 조합별 응답률을 표로 비교합니다.',
    try_it: '응답률 표의 칸에 포인터를 올리면 응답 수와 발송 수가 표시됩니다. 채널별 ROI와 캠페인별 ROI를 함께 비교해 보세요.',
    tech: 'Neptune 코호트 집계, 단일 접점 기여, 페르소나 × 채널 표',
  },
  {
    badge: 'K',
    ko: '등급 상승 경로',
    href: '/tier-up',
    pitch: 'Gold 회원이 Silver 회원보다 많이 사는 카테고리와 상품을 lift로 계산하고, Gold 기준에 가까운 Silver 회원을 승급 후보로 뽑습니다.',
    try_it: 'lift가 높은 상품과 승급 후보 목록을 함께 보면 어떤 후보에게 무엇을 추천할지 정할 수 있습니다.',
    tech: '코호트 lift (Laplace smoothing), LTV 격차 기준 후보 순위',
  },
  {
    badge: 'L',
    ko: '회원-거점 커버리지',
    href: '/coverage',
    pitch: '페르소나에 해당하는 회원의 시도별 분포를 지도에 색으로 표시하고 물류센터 위치를 겹쳐 봅니다. 반경 안에 거점이 없는 시도의 회원 수를 함께 보여 줍니다.',
    try_it: '페르소나를 "캠퍼"로 두고 지표(회원 수, 평균 이탈 위험, 평균 LTV, 미도달 회원 수)와 반경을 바꿔 보세요.',
    tech: 'Member 지역, Region 중심점, 가장 가까운 Warehouse까지 haversine 거리',
  },
  {
    badge: 'M',
    ko: 'VIP 타깃 빌더',
    href: '/vip',
    pitch: '외부 소비 패널 데이터를 회원 데이터에 더해 지갑 점유율을 계산합니다. 외부 지출은 크지만 우리 점유율이 낮은 회원을 포함해 다섯 가지 VIP 정의를 같은 데이터로 봅니다.',
    try_it: '점유율 상한과 카테고리 총액 하한을 좁혀 보세요. 미점유 금액이 큰 회원이 캠페인 우선순위 후보입니다.',
    tech: 'IndustryCategory, HAS_CATEGORY_SPEND, OVERLAPS_WITH (GS1 brick), 지갑 점유율',
  },
  {
    badge: '메타',
    ko: '온톨로지, 객체 탐색, 운영',
    href: '/schema',
    pitch: '시나리오 밖에도 온톨로지 스키마와 속성 표, 역량 질문, 지표 저장소, 온톨로지 규칙, 표준 매핑 표, 매핑 검증 리포트, 클래스 20종의 객체 탐색, 운영 화면(아키텍처, 인프라 자원 상태, 데이터 저장소, 적재, 가드레일, 메모리, 평가, 도구 호출 기록)이 왼쪽 메뉴에 있습니다.',
    try_it: '스키마에서 클래스 25개의 관계와 속성을 본 뒤 역량 질문에서 「전체 검증」을, 온톨로지 규칙에서 「규칙 실행」을 눌러 보세요.',
    tech: 'Cytoscape, ontology/registry.py, 읽기 전용 Cypher 게이트웨이, 운영 API',
  },
];

export function GuidedTour() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);

  // Show once on the first ever visit.
  useEffect(() => {
    try {
      if (!localStorage.getItem(STORAGE_KEY)) {
        // Small delay so the page paints first.
        const t = setTimeout(() => setOpen(true), 500);
        return () => clearTimeout(t);
      }
    } catch { /* ignore */ }
  }, []);

  const closeAndRemember = () => {
    setOpen(false);
    try { localStorage.setItem(STORAGE_KEY, '1'); } catch { /* ignore */ }
  };

  // Escape closes the dialog.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeAndRemember(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  const cur = STEPS[step];

  return (
    <>
      <button
        type="button"
        onClick={() => { setStep(0); setOpen(true); }}
        className="btn btn-secondary btn-sm"
        title="가이드 투어"
      >
        <Play strokeWidth={1.5} />
        가이드
      </button>

      {open && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="가이드 투어"
            className="pop-in relative w-full max-w-2xl mx-4 rounded-xl border border-ink-700 bg-ink-900 shadow-[0_8px_24px_rgb(0_0_0/0.4)]"
          >
            <button
              type="button"
              onClick={closeAndRemember}
              className="absolute top-3 right-3 w-8 h-8 flex items-center justify-center rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors"
              aria-label="닫기"
            >
              <X className="w-4 h-4" strokeWidth={1.5} />
            </button>

            <div className="p-6">
              <div className="flex items-center gap-2 mb-2">
                <span className="tag">{cur.badge}</span>
                <span className="font-mono text-2xs text-ink-500">
                  {step + 1} / {STEPS.length}
                </span>
              </div>
              <h2 className="text-lg font-medium text-ink-100 mb-3">{cur.ko}</h2>

              <p className="text-sm leading-6 text-ink-100 mb-4">{cur.pitch}</p>

              <div className="rounded-md border border-ink-700 bg-ink-800 p-3 mb-3">
                <div className="label mb-1">지금 해보기</div>
                <p className="text-sm leading-6 text-ink-100">{cur.try_it}</p>
              </div>

              <div className="font-mono text-2xs text-ink-500 mb-6">
                {cur.tech}
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setStep((s) => Math.max(0, s - 1))}
                  disabled={step === 0}
                  className="btn btn-ghost btn-sm"
                >
                  <ChevronLeft strokeWidth={1.5} />
                  이전
                </button>

                <Link href={cur.href} onClick={closeAndRemember} className="btn btn-primary btn-sm">
                  이 화면 열기
                  <ArrowRight strokeWidth={1.5} />
                </Link>

                {step < STEPS.length - 1 ? (
                  <button
                    type="button"
                    onClick={() => setStep((s) => Math.min(STEPS.length - 1, s + 1))}
                    className="btn btn-secondary btn-sm"
                  >
                    다음
                    <ChevronRight strokeWidth={1.5} />
                  </button>
                ) : (
                  <button type="button" onClick={closeAndRemember} className="btn btn-secondary btn-sm">
                    완료
                  </button>
                )}
              </div>

              <div className="mt-6 flex justify-center gap-1">
                {STEPS.map((s, i) => (
                  <button
                    key={s.badge}
                    type="button"
                    onClick={() => setStep(i)}
                    className={[
                      'h-1.5 rounded-full transition-colors',
                      i === step ? 'w-8 bg-ink-100' : 'w-1.5 bg-ink-700 hover:bg-ink-600',
                    ].join(' ')}
                    aria-label={`${i + 1}단계 ${s.ko}`}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
