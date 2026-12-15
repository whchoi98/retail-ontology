'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Activity, ArrowLeftRight, ArrowUpRight, BarChart3, BookOpen, Brain,
  CircleHelp, ClipboardCheck, Code2, Database, Gauge, GitBranch, HardDrive,
  Home, ListChecks, ListTree, MapPin, MessageSquare, Search, Server,
  ShieldAlert, ShieldCheck, Store, Target, TrendingDown, Truck, UserCheck,
  Wallet, Workflow, type LucideIcon,
} from 'lucide-react';

import { NAV_CLASSES } from '@/lib/ontology-meta';
import { SidebarAuth } from './SidebarAuth';
import { CompanyLogo } from './CompanyLogo';

type Item = {
  href: string;
  icon: LucideIcon;
  label: string;
  /** Quiet trailing text: a scenario letter or a class label. */
  hint?: string;
};

type Section = { title: string; items: Item[] };

// Scenario titles are the same strings as the page headers and the home list.
const SECTIONS: Section[] = [
  {
    title: '시나리오',
    items: [
      { href: '/',            icon: Home,           label: '홈' },
      { href: '/search',      icon: Search,         label: '의미 검색',          hint: 'A' },
      { href: '/chat',        icon: MessageSquare,  label: '대화형 에이전트',    hint: 'B' },
      { href: '/insights',    icon: BarChart3,      label: 'MD 인사이트',        hint: 'C' },
      { href: '/match',       icon: UserCheck,      label: '페르소나 매칭',      hint: 'D' },
      { href: '/safety',      icon: ShieldAlert,    label: '안전성 렌즈',        hint: 'E' },
      { href: '/substitute',  icon: ArrowLeftRight, label: '대체재 추천',        hint: 'F' },
      { href: '/price',       icon: Store,          label: '가격·가용성 비교',   hint: 'G' },
      { href: '/logistics',   icon: Truck,          label: '물류 네트워크',      hint: 'H' },
      { href: '/churn',       icon: TrendingDown,   label: '이탈 위험 진단',     hint: 'I' },
      { href: '/acquisition', icon: Wallet,         label: '확보 채널 ROI',      hint: 'J' },
      { href: '/tier-up',     icon: ArrowUpRight,   label: '등급 상승 경로',     hint: 'K' },
      { href: '/coverage',    icon: MapPin,         label: '회원-거점 커버리지', hint: 'L' },
      { href: '/vip',         icon: Target,         label: 'VIP 타깃 빌더',      hint: 'M' },
    ],
  },
  {
    title: '온톨로지',
    items: [
      { href: '/schema',     icon: GitBranch,      label: '온톨로지 스키마' },
      { href: '/cq',         icon: CircleHelp,     label: '역량 질문' },
      { href: '/metrics',    icon: Gauge,          label: '지표 저장소' },
      { href: '/rules',      icon: ListChecks,     label: '온톨로지 규칙' },
      { href: '/standards',  icon: BookOpen,       label: '표준 매핑' },
      { href: '/validation', icon: ClipboardCheck, label: '검증 리포트' },
      { href: '/codegraph',  icon: Code2,          label: '코드 지식 그래프' },
    ],
  },
  {
    // Classes with an explorer page, in domain order (lib/ontology-meta.ts).
    title: '객체 탐색',
    items: NAV_CLASSES.map((c) => ({
      href: `/objects/${c.slug}`,
      icon: c.icon,
      label: c.ko,
      hint: c.label,
    })),
  },
  {
    title: '파이프라인',
    items: [
      { href: '/ops/architecture', icon: Workflow,  label: '아키텍처와 동작 방식' },
      { href: '/ops/resources',    icon: Server,    label: '인프라 자원 상태' },
      { href: '/ops/stores',       icon: HardDrive, label: '데이터 저장소' },
      { href: '/ops/ingest',    icon: Database,    label: '데이터 적재' },
      { href: '/ops/guardrail', icon: ShieldCheck, label: '가드레일' },
      { href: '/ops/memory',    icon: Brain,       label: '메모리 히스토리' },
      { href: '/ops/eval',      icon: Activity,    label: '평가 결과' },
      { href: '/ops/trace',     icon: ListTree,    label: '도구 호출 트레이스' },
    ],
  },
];

function isActive(pathname: string, item: Item): boolean {
  if (item.href === '/') return pathname === '/';
  return pathname === item.href || pathname.startsWith(item.href + '/');
}

/** Three linked nodes — the product in one glyph. Flat, one colour. Keep in
 *  step with app/icon.svg. */
function Mark() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden className="shrink-0 text-ink-100">
      <path d="M6 6.5 14 4.5M6 7.5l5.5 7M14.5 6l-2 8" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" />
      <circle cx="4.5" cy="7" r="2.5" fill="currentColor" />
      <circle cx="15.5" cy="4" r="2" fill="currentColor" />
      <circle cx="12" cy="15.5" r="2.5" fill="currentColor" />
    </svg>
  );
}

export function Sidebar() {
  const pathname = usePathname() ?? '/';
  const navRef = useRef<HTMLElement>(null);

  // The list is longer than the viewport, so a deep link to an object or
  // pipeline page would otherwise open with its own row out of sight. The
  // account block under the list grows once the session is known and can
  // cover the row again, hence the observer.
  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return undefined;
    const reveal = () => {
      const row = nav.querySelector('[aria-current="page"]');
      if (!row) return;
      const box = nav.getBoundingClientRect();
      const r = row.getBoundingClientRect();
      if (r.top < box.top || r.bottom > box.bottom) {
        nav.scrollTop += r.top - box.top - (box.height - r.height) / 2;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [pathname]);

  return (
    <aside className="w-64 shrink-0 bg-ink-975 border-r border-ink-700 flex flex-col">
      <div className="h-14 shrink-0 flex items-center justify-between gap-2 pl-5 pr-3 border-b border-ink-700">
        <div className="flex items-center gap-3 min-w-0">
          <Mark />
          <div className="min-w-0">
            <div className="text-sm font-medium text-ink-100 leading-5 truncate">Ontology Retail</div>
            <div className="text-2xs text-ink-500 leading-4 truncate">리테일·CPG 데모 v0.7.0</div>
          </div>
        </div>
        <CompanyLogo />
      </div>

      <nav ref={navRef} className="flex-1 overflow-y-auto px-3 pb-4">
        {SECTIONS.map((section) => (
          <div key={section.title}>
            <div className="label px-2 pt-6 pb-2">{section.title}</div>
            <ul className="space-y-0.5">
              {section.items.map((item) => {
                const Icon = item.icon;
                const active = isActive(pathname, item);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={[
                        'flex items-center gap-2 h-8 px-2 rounded-md text-sm transition-colors',
                        active
                          ? 'bg-ink-800 text-ink-100 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]'
                          : 'text-ink-400 hover:bg-ink-900 hover:text-ink-100',
                      ].join(' ')}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-ink-100' : 'text-ink-500'}`} strokeWidth={1.5} />
                      <span className="flex-1 min-w-0 truncate">{item.label}</span>
                      {item.hint && (
                        <span className="shrink-0 font-mono text-2xs text-ink-500">{item.hint}</span>
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="border-t border-ink-700 px-5 py-3 text-2xs leading-4 text-ink-500">
        <div>합성 데이터</div>
        <div>GS1 GPC, FoodOn, INCI, 식약처 기준</div>
      </div>

      <SidebarAuth />
    </aside>
  );
}
