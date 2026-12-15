import Link from 'next/link';
import { ArrowRight } from 'lucide-react';

import { PageHeader } from '@/components/PageHeader';
import { DomainGlyph } from '@/components/graph/DomainGlyph';
import { SchemaGraph } from '@/components/graph/SchemaGraph';
import {
  CLASSES, DOMAINS, NAV_CLASSES, RELATION_TYPES, TOTAL_NODES,
} from '@/lib/ontology-meta';

// Titles match the sidebar; each line names only what the scenario's API does.
const SCENARIOS: { href: string; code: string; title: string; desc: string }[] = [
  { href: '/search',      code: 'A', title: '의미 검색',          desc: '한국어 문장으로 상품을 찾고 1-hop 관계 그래프로 확인' },
  { href: '/chat',        code: 'B', title: '대화형 에이전트',    desc: 'Guardrails를 적용한 대화, 에이전트가 도구 7개 중에서 골라 호출' },
  { href: '/insights',    code: 'C', title: 'MD 인사이트',        desc: 'Neptune 트렌드 집계를 Sonnet 5.5 요약과 막대로 정리' },
  { href: '/match',       code: 'D', title: '페르소나 매칭',      desc: '페르소나의 관심사와 선호, 회피 성분으로 상품 추천' },
  { href: '/safety',      code: 'E', title: '안전성 렌즈',        desc: '임산부, 어린이 등 프로파일별 회피 성분 포함 상품 확인' },
  { href: '/substitute',  code: 'F', title: '대체재 추천',        desc: '같은 카테고리에서 성분과 관심사가 겹치는 다른 브랜드 상품' },
  { href: '/price',       code: 'G', title: '가격·가용성 비교',   desc: '네 채널의 가격, 할인, 재고 비교와 페르소나 선호 채널' },
  { href: '/logistics',   code: 'H', title: '물류 네트워크',      desc: '물류센터와 운송 구간 지도, 거점별 재고와 최근 출하' },
  { href: '/churn',       code: 'I', title: '이탈 위험 진단',     desc: 'RFM 기반 이탈 위험 분포와 재방문 캠페인 추천' },
  { href: '/acquisition', code: 'J', title: '확보 채널 ROI',      desc: '캠페인과 채널의 ROI, 페르소나별 응답률 비교' },
  { href: '/tier-up',     code: 'K', title: '등급 상승 경로',     desc: 'Gold와 Silver의 구매 차이(lift)와 승급 후보 회원' },
  { href: '/coverage',    code: 'L', title: '회원-거점 커버리지', desc: '시도별 회원 분포와 물류센터 반경 밖 회원 수' },
  { href: '/vip',         code: 'M', title: 'VIP 타깃 빌더',      desc: '외부 소비 패널과 지갑 점유율로 보는 다섯 가지 VIP 정의' },
];

const REFERENCES = ['GS1 GPC', 'FoodOn', 'INCI', 'schema.org', '식약처 식품 분류', '식약처 효능 표시'];

export default function HomePage() {
  return (
    <div className="min-h-full flex flex-col">
      <PageHeader
        title="홈"
        meta={`클래스 ${CLASSES.length}개, 관계 유형 ${RELATION_TYPES}개, 노드 ${TOTAL_NODES.toLocaleString()}개 (합성 데이터)`}
      />

      <div className="flex-1 mx-auto w-full max-w-7xl px-6 pt-8 pb-12">
        <div className="max-w-3xl">
          <h2 className="text-2xl leading-8 font-medium text-ink-100">
            상품, 고객, 회원, 물류 데이터를 하나의 온톨로지로 연결합니다
          </h2>
          <p className="mt-3 text-sm leading-6 text-ink-400">
            MD, 마케터, 물류 담당자가 같은 지식 그래프에 각자의 질문을 합니다.
            오른쪽 위에서 페르소나를 고르면 가격 비교, 회원 지도, 커버리지, VIP 화면이 그 페르소나 기준으로 바뀝니다.
          </p>
        </div>

        <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
          <section aria-labelledby="home-scenarios">
            <h3 id="home-scenarios" className="label h-6">시나리오</h3>
            <ul className="card overflow-hidden divide-y divide-ink-700">
              {SCENARIOS.map((s) => (
                <li key={s.href}>
                  <Link
                    href={s.href}
                    className="group h-14 px-4 flex items-center gap-3 hover:bg-ink-800 transition-colors"
                  >
                    <span className="tag w-6 justify-center px-0">{s.code}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-ink-100">{s.title}</span>
                      <span className="block text-xs text-ink-400 truncate">{s.desc}</span>
                    </span>
                    <ArrowRight
                      className="w-4 h-4 shrink-0 text-ink-500 opacity-0 group-hover:opacity-100 transition-opacity"
                      strokeWidth={1.5}
                    />
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          {/* Stretches to the scenario list's height; the graph fills it. */}
          <section aria-labelledby="home-ontology" className="flex flex-col">
            <div className="h-6 shrink-0 flex items-start justify-between">
              <h3 id="home-ontology" className="label">온톨로지</h3>
              <Link href="/schema" className="text-xs text-ink-400 hover:text-ink-100 transition-colors">
                스키마 전체 보기
              </Link>
            </div>
            <div className="flex-1 min-h-[480px]">
              <SchemaGraph linkToObjects height="100%" />
            </div>
          </section>
        </div>

        <section className="mt-10" aria-labelledby="home-classes">
          <h3 id="home-classes" className="label h-6">객체 클래스</h3>
          <div className="grid gap-x-8 gap-y-6 sm:grid-cols-2 lg:grid-cols-5">
            {DOMAINS.map((d) => (
              <div key={d.id}>
                <div className="h-8 flex items-center gap-2 border-b border-ink-700 text-xs text-ink-400">
                  <DomainGlyph domain={d} />
                  {d.ko}
                </div>
                <ul className="mt-1">
                  {NAV_CLASSES.filter((c) => c.domain === d.id).map((c) => (
                    <li key={c.label}>
                      <Link
                        href={`/objects/${c.slug}`}
                        className="-mx-2 h-8 px-2 rounded-md flex items-center gap-2 text-sm text-ink-100 hover:bg-ink-800 transition-colors"
                      >
                        <span className="min-w-0 flex-1 truncate">{c.ko}</span>
                        {c.count !== undefined && (
                          <span className="font-mono text-2xs text-ink-500">{c.count.toLocaleString()}</span>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <footer className="mt-10 pt-6 border-t border-ink-700">
          <p className="text-xs leading-5 text-ink-500">
            상품, 리뷰, 페르소나, 회원, 캠페인은 합성 데이터입니다. 분류와 성분은 아래 표준을 기준으로 매핑했습니다
          </p>
          <ul className="mt-3 flex flex-wrap gap-2">
            {REFERENCES.map((r) => (
              <li key={r} className="sku-tag">{r}</li>
            ))}
          </ul>
        </footer>
      </div>
    </div>
  );
}
