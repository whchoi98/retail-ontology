// The 25 ontology classes as the web shows them: Korean name, one-line
// description, icon, node count, object-explorer slug and the domain each
// belongs to. Home, the sidebar, the schema page, the object explorer and the
// graph legend all read this, so a class looks the same wherever it appears.
//
// Labels, slugs and relationships mirror the API (`_TYPE_REGISTRY` in
// api/routers/objects.py, `_CLASSES` / `_RELATIONS` in api/routers/ontology.py).
// Counts are the synthetic dataset in data/output.
// `tests/test_ontology_registry.py` fails when any of it drifts.

import {
  Boxes, Building2, CalendarClock, Crown, FlaskConical, HeartPulse, Layers,
  MapPin, Megaphone, MessageCircle, Package, PackageCheck, Percent, Receipt,
  Route as RouteIcon, Salad, Send, Store, Tag, Target, TrendingUp, Truck,
  UserCircle, Users, Warehouse,
  type LucideIcon,
} from 'lucide-react';

export type DomainId = 'catalog' | 'standards' | 'shopper' | 'membership' | 'logistics';

/** Cytoscape node shapes used as the second (colour-blind-safe) encoding. */
export type DomainShape = 'round-rectangle' | 'diamond' | 'hexagon' | 'triangle' | 'ellipse';

export interface Domain {
  id: DomainId;
  ko: string;
  /** Graph mark colour. Chosen so every pair clears the normal-vision floor on
   *  the dark surface; magenta/aqua are told apart by shape under deuteranopia. */
  color: string;
  shape: DomainShape;
}

export const DOMAINS: readonly Domain[] = [
  { id: 'catalog',    ko: '상품',        color: '#338ced', shape: 'round-rectangle' },
  { id: 'standards',  ko: '분류·성분',   color: '#b9b9be', shape: 'hexagon' },
  { id: 'shopper',    ko: '고객 이해',   color: '#e24d8b', shape: 'triangle' },
  { id: 'membership', ko: '회원·마케팅', color: '#00a888', shape: 'ellipse' },
  { id: 'logistics',  ko: '유통·물류',   color: '#d28e05', shape: 'diamond' },
];

export interface ClassMeta {
  /** Node label in the graph, e.g. `Product`. */
  label: string;
  /** `/objects/<slug>` — absent for a class with no explorer page. */
  slug?: string;
  ko: string;
  desc: string;
  domain: DomainId;
  icon: LucideIcon;
  /** Nodes of this label in the synthetic dataset; absent when the class is
   *  derived from other rows (Ingredient, Category) or has no data yet. */
  count?: number;
  /** Listed in the sidebar and on the home page. Shipment and Inventory are
   *  reached by URL and neighbour taps only. */
  nav: boolean;
}

export const CLASSES: readonly ClassMeta[] = [
  { label: 'Product',          slug: 'product',           ko: '상품',          desc: '판매 단위 SKU, 식품과 뷰티',                 domain: 'catalog',    icon: Package,       count: 250,   nav: true },
  { label: 'Brand',            slug: 'brand',             ko: '브랜드',        desc: '상품을 묶는 브랜드',                         domain: 'catalog',    icon: Tag,           count: 60,    nav: true },
  { label: 'Manufacturer',     slug: 'manufacturer',      ko: '제조사',        desc: '브랜드를 보유한 제조사',                     domain: 'catalog',    icon: Building2,     count: 30,    nav: true },

  { label: 'Category',         slug: 'category',          ko: '카테고리',      desc: 'GS1 GPC brick 코드와 한국 소분류',           domain: 'standards',  icon: Layers,                      nav: true },
  { label: 'Ingredient',       slug: 'ingredient',        ko: '성분',          desc: 'INCI 화장품 성분과 식품 원재료',             domain: 'standards',  icon: FlaskConical,                nav: true },
  { label: 'Nutrient',                                    ko: '영양소',        desc: 'FoodOn 영양소 (스키마만, 데이터 없음)',      domain: 'standards',  icon: Salad,                       nav: false },

  { label: 'Persona',          slug: 'persona',           ko: '페르소나',      desc: '기준 페르소나 5개와 서술형 페르소나 40개',   domain: 'shopper',    icon: Users,         count: 45,    nav: true },
  { label: 'Concern',          slug: 'concern',           ko: '관심사/효능',   desc: '피부 고민, 식이 제한 같은 구매 이유',        domain: 'shopper',    icon: HeartPulse,    count: 25,    nav: true },
  { label: 'Trend',            slug: 'trend',             ko: '트렌드',        desc: '성분과 카테고리에 걸친 소비 트렌드',         domain: 'shopper',    icon: TrendingUp,    count: 30,    nav: true },
  { label: 'Review',           slug: 'review',            ko: '리뷰',          desc: '페르소나가 쓴 상품 리뷰',                    domain: 'shopper',    icon: MessageCircle, count: 2480,  nav: true },

  { label: 'Member',           slug: 'member',            ko: '회원',          desc: '멤버십 회원, RFM과 이탈 위험 점수 보유',     domain: 'membership', icon: UserCircle,    count: 1000,  nav: true },
  { label: 'MembershipTier',   slug: 'tier',              ko: '회원등급',      desc: 'Bronze, Silver, Gold, VIP',                  domain: 'membership', icon: Crown,         count: 4,     nav: true },
  { label: 'Campaign',         slug: 'campaign',          ko: '캠페인',        desc: '페르소나를 겨냥한 마케팅 캠페인',            domain: 'membership', icon: Megaphone,     count: 20,    nav: true },
  { label: 'Touchpoint',       slug: 'touchpoint',        ko: '접점',          desc: '캠페인이 회원에게 도달한 기록',              domain: 'membership', icon: Send,          count: 10021, nav: true },
  { label: 'Transaction',      slug: 'transaction',       ko: '거래',          desc: '회원의 상품 구매 기록',                      domain: 'membership', icon: Receipt,       count: 7862,  nav: true },
  { label: 'Promotion',                                   ko: '프로모션',      desc: '상품 프로모션 (스키마만, 데이터 없음)',      domain: 'membership', icon: Percent,                     nav: false },
  { label: 'IndustryCategory', slug: 'industry_category', ko: '산업 카테고리', desc: '외부 소비 패널의 업종 분류',                 domain: 'membership', icon: Target,        count: 10,    nav: true },

  { label: 'Channel',          slug: 'channel',           ko: '채널',          desc: '편의점, 대형마트, H&B, 새벽배송',            domain: 'logistics',  icon: Store,         count: 4,     nav: true },
  { label: 'Region',           slug: 'region',            ko: '지역',          desc: '시도와 시군구',                              domain: 'logistics',  icon: MapPin,        count: 51,    nav: true },
  { label: 'Warehouse',        slug: 'warehouse',         ko: '물류센터',      desc: '제조사 DC, 3PL 허브, 채널 RDC, 라스트마일',  domain: 'logistics',  icon: Warehouse,     count: 30,    nav: true },
  { label: 'Carrier',          slug: 'carrier',           ko: '운송사',        desc: '구간 운송을 맡는 운송사',                    domain: 'logistics',  icon: Truck,         count: 7,     nav: true },
  { label: 'Route',                                       ko: '운송 구간',     desc: '물류센터 사이의 운송 구간',                  domain: 'logistics',  icon: RouteIcon,     count: 76,    nav: false },
  { label: 'Shipment',         slug: 'shipment',          ko: '출하',          desc: '구간을 지나는 상품 출하 기록',               domain: 'logistics',  icon: PackageCheck,  count: 2280,  nav: false },
  { label: 'Inventory',        slug: 'inventory',         ko: '재고',          desc: '물류센터별 SKU 재고',                        domain: 'logistics',  icon: Boxes,         count: 940,   nav: false },
  { label: 'Event',            slug: 'event',             ko: '이벤트',        desc: '지역과 카테고리 수요에 영향을 주는 사건',    domain: 'logistics',  icon: CalendarClock, count: 12,    nav: true },
];

const BY_LABEL: ReadonlyMap<string, ClassMeta> = new Map(CLASSES.map((c) => [c.label, c]));
const BY_SLUG: ReadonlyMap<string, ClassMeta> = new Map(
  CLASSES.filter((c) => c.slug).map((c) => [c.slug as string, c]),
);
const DOMAIN_BY_ID: ReadonlyMap<DomainId, Domain> = new Map(DOMAINS.map((d) => [d.id, d]));

/** Neutral mark for a label the registry doesn't know (defensive — the API
 *  only returns registry labels). */
export const UNKNOWN_DOMAIN: Domain = { id: 'standards', ko: '기타', color: '#85858b', shape: 'ellipse' };

export function classMeta(label: string | undefined | null): ClassMeta | undefined {
  return label ? BY_LABEL.get(label) : undefined;
}

export function classBySlug(slug: string | undefined | null): ClassMeta | undefined {
  return slug ? BY_SLUG.get(slug) : undefined;
}

export function domainById(id: DomainId): Domain {
  return DOMAIN_BY_ID.get(id) ?? UNKNOWN_DOMAIN;
}

export function domainOf(label: string | undefined | null): Domain {
  const meta = classMeta(label);
  return (meta && DOMAIN_BY_ID.get(meta.domain)) ?? UNKNOWN_DOMAIN;
}

export function classesIn(domain: DomainId): ClassMeta[] {
  return CLASSES.filter((c) => c.domain === domain);
}

/** Classes with an explorer page that the sidebar and the home page list. */
export const NAV_CLASSES: readonly ClassMeta[] = CLASSES.filter((c) => c.nav && c.slug);

/** Nodes counted from data/output (classes without a count are left out). */
export const TOTAL_NODES = CLASSES.reduce((sum, c) => sum + (c.count ?? 0), 0);

/** Class-level relationships: `(source)-[:TYPE]->(target)`, one per entry of
 *  `_RELATIONS`. A type can join several class pairs (INVOLVES, CARRIED_BY). */
export type Relation = readonly [source: string, type: string, target: string];

export const RELATIONS: readonly Relation[] = [
  ['Product', 'BY_BRAND', 'Brand'],
  ['Brand', 'MANUFACTURED_BY', 'Manufacturer'],
  ['Product', 'IN_CATEGORY', 'Category'],
  ['Product', 'HAS_INGREDIENT', 'Ingredient'],
  ['Product', 'HAS_NUTRIENT', 'Nutrient'],
  ['Product', 'TARGETS_CONCERN', 'Concern'],
  ['Concern', 'PREFERS_INGREDIENT', 'Ingredient'],
  ['Concern', 'AVOIDS_INGREDIENT', 'Ingredient'],
  ['Trend', 'INVOLVES', 'Ingredient'],
  ['Trend', 'INVOLVES', 'Category'],
  ['Persona', 'HAS_CONCERN', 'Concern'],
  ['Review', 'ABOUT', 'Product'],
  ['Review', 'WRITTEN_BY', 'Persona'],
  ['Promotion', 'PROMOTES', 'Product'],
  ['Product', 'AVAILABLE_IN', 'Channel'],
  ['Warehouse', 'LOCATED_IN', 'Region'],
  ['Manufacturer', 'OPERATES', 'Warehouse'],
  ['Channel', 'FULFILLED_BY', 'Warehouse'],
  ['Route', 'FROM', 'Warehouse'],
  ['Route', 'TO', 'Warehouse'],
  ['Route', 'CARRIED_BY', 'Carrier'],
  ['Shipment', 'VIA', 'Route'],
  ['Shipment', 'CARRIED_BY', 'Carrier'],
  ['Shipment', 'CONTAINS', 'Product'],
  ['Event', 'AFFECTS_REGION', 'Region'],
  ['Event', 'AFFECTS_CATEGORY', 'Category'],
  ['Inventory', 'HELD_AT', 'Warehouse'],
  ['Inventory', 'OF_SKU', 'Product'],
  ['Member', 'BELONGS_TO', 'MembershipTier'],
  ['Member', 'MATCHES_PERSONA', 'Persona'],
  ['Member', 'PREFERS_CHANNEL', 'Channel'],
  ['Member', 'MADE', 'Transaction'],
  ['Transaction', 'OF_PRODUCT', 'Product'],
  ['Member', 'HAS_TOUCHPOINT', 'Touchpoint'],
  ['Touchpoint', 'FROM_CAMPAIGN', 'Campaign'],
  ['Campaign', 'TARGETS', 'Persona'],
  ['Member', 'LIVES_IN', 'Region'],
  ['Persona', 'DERIVED_FROM', 'Persona'],
  ['Member', 'HAS_CATEGORY_SPEND', 'IndustryCategory'],
  ['IndustryCategory', 'OVERLAPS_WITH', 'Category'],
];

export const RELATION_TYPES = new Set(RELATIONS.map((r) => r[1])).size;

/** Relationships leaving and entering one class. */
export function relationsOf(label: string): { out: Relation[]; in: Relation[] } {
  return {
    out: RELATIONS.filter((r) => r[0] === label),
    in: RELATIONS.filter((r) => r[2] === label),
  };
}

/** The domain's graph mark as a small inline glyph — same shape and colour
 *  the graph canvas draws, so a legend, a list and a node read as one thing. */
export const SHAPE_PATHS: Record<DomainShape, string> = {
  'round-rectangle': 'M3.5 1h5A2.5 2.5 0 0 1 11 3.5v5A2.5 2.5 0 0 1 8.5 11h-5A2.5 2.5 0 0 1 1 8.5v-5A2.5 2.5 0 0 1 3.5 1Z',
  diamond: 'M6 0.5 11.5 6 6 11.5 0.5 6Z',
  hexagon: 'M3 1h6l2.6 5L9 11H3L0.4 6Z',
  triangle: 'M6 1 11.5 11h-11Z',
  ellipse: 'M6 1a5 5 0 1 0 0 10A5 5 0 0 0 6 1Z',
};
