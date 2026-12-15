'use client';

// What GET /api/ontology/properties returns, as the schema page shows it:
//   FieldList      the properties of one class (side panel of the graph tab)
//   ClassTables    every class with its property table
//   RelationTable  every relationship type with the classes it joins
// Class names, domains and node counts still come from lib/ontology-meta.ts;
// the properties and the relationship details are the API's (ontology/registry.py
// joined with data/schemas.py), so nothing about a field is typed into the web.

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ArrowRight, Search as SearchIcon } from 'lucide-react';

import { DomainGlyph } from '@/components/graph/DomainGlyph';
import { KpiStrip } from '@/components/KpiStrip';
import type {
  ClassField, FieldRef, OntologyClass, OntologyRelation, OntologySchema, RelationPair,
} from '@/lib/definitions-client';
import { fmtInt } from '@/lib/format';
import {
  DOMAINS, UNKNOWN_DOMAIN, classMeta, classesIn, domainOf, type Domain,
} from '@/lib/ontology-meta';

/** How the loader keeps a field (`data/load.py`). */
const STORAGE: Record<string, string> = {
  node: '노드 속성',
  node_joined: '노드 속성, 목록을 세미콜론으로 연결',
  edge: '관계로만 저장',
  dropped: '적재하지 않음',
};

const storageText = (storage: string) => STORAGE[storage] ?? storage;

function ClassName({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center gap-2 whitespace-nowrap">
      <DomainGlyph domain={domainOf(label)} />
      {classMeta(label)?.ko ?? label}
    </span>
  );
}

/** The relationship a field becomes, read aloud: an arrow icon says nothing
 *  to a screen reader. */
function refTitle(ref: FieldRef): string {
  const other = classMeta(ref.target)?.ko ?? ref.target;
  const end = ref.outgoing ? '도착' : '출발';
  return `${ref.rel} 관계, ${end} 클래스 ${other}${ref.loaded ? '' : ', 적재되는 데이터 없음'}`;
}

/** The relationship and the class at its other end. A button: the caller
 *  decides where that class is shown. */
function RefButton({ fieldRef, onPick }: { fieldRef: FieldRef; onPick: (label: string) => void }) {
  const Arrow = fieldRef.outgoing ? ArrowRight : ArrowLeft;
  return (
    <button
      type="button"
      onClick={() => onPick(fieldRef.target)}
      aria-label={refTitle(fieldRef)}
      title={refTitle(fieldRef)}
      className="flex h-6 max-w-full items-center gap-2 text-xs text-ink-400 transition-colors hover:text-ink-100"
    >
      <span className="truncate font-mono text-2xs">{fieldRef.rel}</span>
      <Arrow className="h-3 w-3 shrink-0 text-ink-500" strokeWidth={1.5} aria-hidden />
      <ClassName label={fieldRef.target} />
    </button>
  );
}

function Marks({ field }: { field: ClassField }) {
  return (
    <>
      {field.identifier && <span className="shrink-0 text-2xs text-ink-400">식별자</span>}
      {field.required && !field.identifier && <span className="shrink-0 text-2xs text-ink-400">필수</span>}
      {field.added_by_loader && (
        <span className="shrink-0 text-2xs text-ink-400" title="원본 레코드에는 없고 적재할 때 추가하는 속성">
          적재 시 추가
        </span>
      )}
    </>
  );
}

// ─── The properties of one class (graph tab, side panel) ────────────────────

export function FieldList({ cls, onPick }: { cls: OntologyClass; onPick: (label: string) => void }) {
  return (
    <ul className="divide-y divide-ink-700">
      {cls.fields.map((f) => (
        <li key={f.name} className="py-2">
          <div className="flex items-center gap-2 text-xs">
            <span className="min-w-0 truncate font-mono text-ink-100">{f.name}</span>
            <Marks field={f} />
            <span className="ml-auto shrink-0 font-mono text-2xs text-ink-500">{f.type}</span>
          </div>
          {f.values.length > 0 && (
            <p className="mt-1 truncate text-2xs text-ink-500" title={f.values.join(', ')}>
              허용 값 <span className="font-mono">{f.values.join(', ')}</span>
            </p>
          )}
          {f.storage !== 'node' && <p className="mt-1 text-2xs text-ink-500">{storageText(f.storage)}</p>}
          {f.refs.map((r) => (
            <RefButton key={`${r.rel}-${r.target}-${r.outgoing}`} fieldRef={r} onPick={onPick} />
          ))}
        </li>
      ))}
    </ul>
  );
}

// ─── Shared: a filter box ───────────────────────────────────────────────────

function FilterBox({ value, onChange, placeholder, label }: {
  value: string; onChange: (v: string) => void; placeholder: string; label: string;
}) {
  return (
    <div className="relative w-full max-w-xs">
      <SearchIcon
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
        strokeWidth={1.5}
        aria-hidden
      />
      <input
        className="field pl-9"
        placeholder={placeholder}
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

const has = (needle: string, ...texts: (string | undefined | null)[]) =>
  texts.some((t) => t?.toLowerCase().includes(needle));

// ─── Every class with its properties ────────────────────────────────────────

function ClassCard({ cls, onPick }: { cls: OntologyClass; onPick: (label: string) => void }) {
  const meta = classMeta(cls.label);
  return (
    <section
      id={`class-${cls.label}`}
      aria-labelledby={`class-${cls.label}-name`}
      className="card scroll-mt-20 overflow-hidden"
    >
      <header className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-b border-ink-700 px-4 py-2">
        <DomainGlyph domain={domainOf(cls.label)} />
        <h3 id={`class-${cls.label}-name`} className="text-sm font-medium text-ink-100">{cls.ko || cls.label}</h3>
        <span className="tag">{cls.label}</span>
        {cls.entry && (
          <span className="text-2xs text-ink-400" title="질의가 탐색을 시작할 수 있는 클래스">진입 클래스</span>
        )}
        {!cls.loaded && <span className="badge badge-warn">적재되는 데이터 없음</span>}
        <span className="ml-auto font-mono text-2xs text-ink-500">
          속성 {cls.fields.length}개{meta?.count !== undefined ? `, 노드 ${fmtInt(meta.count)}개` : ''}
        </span>
        {meta?.slug && (
          <Link href={`/objects/${meta.slug}`} className="text-xs text-ink-400 transition-colors hover:text-ink-100">
            객체 탐색
          </Link>
        )}
      </header>
      {/* Fixed widths: the columns line up from one card to the next. Below the
          minimum the card scrolls sideways instead of cutting a name. */}
      <div className="overflow-x-auto">
        <table className="table min-w-[860px] table-fixed">
          <colgroup>
            <col className="w-[28%]" />
            <col className="w-[22%]" />
            <col className="w-[22%]" />
            <col className="w-[28%]" />
          </colgroup>
          <thead>
            <tr>
              <th>속성</th>
              <th>타입</th>
              <th>저장</th>
              <th>관계</th>
            </tr>
          </thead>
          <tbody>
            {cls.fields.map((f) => (
              <tr key={f.name} className="align-top">
                <td>
                  <span className="flex min-h-6 items-center gap-2 whitespace-nowrap">
                    <span className="font-mono text-ink-100">{f.name}</span>
                    <Marks field={f} />
                  </span>
                  {f.note && <p className="text-2xs leading-4 text-ink-500">{f.note}</p>}
                </td>
                <td>
                  <span className="flex min-h-6 items-center font-mono text-ink-400">{f.type}</span>
                  {f.values.length > 0 && (
                    <p className="text-2xs leading-4 text-ink-500">
                      허용 값 <span className="font-mono">{f.values.join(', ')}</span>
                    </p>
                  )}
                  {f.default != null && (
                    <p className="text-2xs leading-4 text-ink-500">
                      기본값 <span className="font-mono">{f.default}</span>
                    </p>
                  )}
                </td>
                <td>
                  <span className="flex min-h-6 items-center text-ink-400">{storageText(f.storage)}</span>
                </td>
                <td>
                  {f.refs.length > 0
                    ? f.refs.map((r) => (
                      <RefButton key={`${r.rel}-${r.target}-${r.outgoing}`} fieldRef={r} onPick={onPick} />
                    ))
                    : <span className="flex min-h-6 items-center text-ink-500">-</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="border-t border-ink-700 px-4 py-2 text-2xs text-ink-500">
        식별자 <span className="font-mono">{cls.key}</span>
        {cls.name_field ? <>, 표시 이름 <span className="font-mono">{cls.name_field}</span></> : null}
        {cls.source ? <>, 원본 <span className="font-mono">{cls.source}</span></> : null}
      </p>
    </section>
  );
}

export function ClassTables({ schema }: { schema: OntologySchema }) {
  const [filter, setFilter] = useState('');
  const f = filter.trim().toLowerCase();
  const byLabel = new Map(schema.classes.map((c) => [c.label, c]));

  const matches = (c: OntologyClass) =>
    !f || has(f, c.label, c.ko, classMeta(c.label)?.desc) || c.fields.some((fd) => has(f, fd.name));

  // The domains of the web, then anything the API names that the web does not
  // know (tests/test_ontology_registry.py keeps that list empty).
  const groups: { domain: Domain; items: OntologyClass[] }[] = DOMAINS.map((d) => ({
    domain: d,
    items: classesIn(d.id).flatMap((m) => byLabel.get(m.label) ?? []),
  }));
  groups.push({ domain: UNKNOWN_DOMAIN, items: schema.classes.filter((c) => !classMeta(c.label)) });
  const shown = groups
    .map((g) => ({ ...g, items: g.items.filter(matches) }))
    .filter((g) => g.items.length > 0);

  // A relationship names another class: clear the filter so its card exists, then go to it.
  const goTo = (label: string) => {
    setFilter('');
    requestAnimationFrame(() => {
      document.getElementById(`class-${label}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
  };

  return (
    <>
      <KpiStrip
        kpis={[
          { label: '클래스', value: `${fmtInt(schema.class_count)}개` },
          { label: '속성', value: `${fmtInt(schema.property_count)}개` },
          { label: '진입 클래스', value: `${fmtInt(schema.entry_count)}개` },
          { label: '적재되는 데이터가 없는 클래스', value: `${fmtInt(schema.classes.filter((c) => !c.loaded).length)}개` },
        ]}
      />
      <div className="mt-6 flex flex-wrap items-start gap-4">
        <p className="min-w-0 max-w-3xl flex-1 text-sm leading-6 text-ink-400">
          클래스마다 속성의 타입과 필수 여부, 그래프에 저장하는 방식, 그 속성에서 만드는 관계를 표시합니다.
          다른 클래스를 가리키는 속성은 관계가 되고, 값 목록은 세미콜론으로 이어 노드 속성 하나로 저장합니다.
        </p>
        <FilterBox value={filter} onChange={setFilter} placeholder="클래스 또는 속성 이름" label="클래스와 속성 필터" />
      </div>

      {shown.length === 0 && <p className="mt-4 text-sm text-ink-500">일치하는 클래스가 없습니다</p>}

      {shown.map(({ domain, items }) => (
        <section key={domain.ko} className="mt-4">
          <h2 className="flex h-8 items-center gap-2 text-xs font-normal text-ink-400">
            <DomainGlyph domain={domain} />
            {domain.ko}
            <span className="font-mono text-2xs text-ink-500">{items.length}</span>
          </h2>
          <div className="space-y-4">
            {items.map((c) => <ClassCard key={c.label} cls={c} onPick={goTo} />)}
          </div>
        </section>
      ))}
    </>
  );
}

// ─── Every relationship type ────────────────────────────────────────────────

/** Where the relationship comes from: the record field that holds the other
 *  end's id, or how the loader derives it. */
function PairSource({ pair }: { pair: RelationPair }) {
  if (pair.record && pair.field) {
    return <span className="font-mono text-2xs text-ink-400">{pair.record}.{pair.field}</span>;
  }
  if (pair.derived) return <span className="text-2xs leading-4 text-ink-400">{pair.derived}</span>;
  return <span className="text-2xs text-ink-500">-</span>;
}

const LINE = 'flex min-h-6 items-center gap-2';

function RelationRow({ relation }: { relation: OntologyRelation }) {
  return (
    <tr className="align-top">
      <td>
        <span className={`${LINE} whitespace-nowrap font-mono text-ink-100`}>{relation.rel}</span>
        {!relation.loaded && <span className="badge badge-warn">적재되는 데이터 없음</span>}
      </td>
      <td className="text-ink-400">
        {relation.pairs.map((p, i) => <span key={i} className={LINE}><ClassName label={p.source} /></span>)}
      </td>
      <td className="text-ink-400">
        {relation.pairs.map((p, i) => <span key={i} className={LINE}><ClassName label={p.target} /></span>)}
      </td>
      <td>
        {relation.pairs.map((p, i) => <span key={i} className={LINE}><PairSource pair={p} /></span>)}
      </td>
      <td>
        <span className={`${LINE} font-mono text-2xs text-ink-400`}>
          {relation.props.length > 0 ? relation.props.join(', ') : <span className="text-ink-500">-</span>}
        </span>
      </td>
    </tr>
  );
}

export function RelationTable({ schema }: { schema: OntologySchema }) {
  const [filter, setFilter] = useState('');
  const f = filter.trim().toLowerCase();
  const names = (labels: string[]) => labels.flatMap((l) => [l, classMeta(l)?.ko]);
  const rows = schema.relations.filter(
    (r) => !f || has(f, r.rel, ...names(r.sources), ...names(r.targets), ...r.props),
  );

  return (
    <>
      <KpiStrip
        kpis={[
          { label: '관계 유형', value: `${fmtInt(schema.relation_type_count)}개` },
          { label: '클래스 간 관계', value: `${fmtInt(schema.relation_count)}개` },
          { label: '속성이 있는 관계 유형', value: `${fmtInt(schema.relations.filter((r) => r.props.length > 0).length)}개` },
          { label: '적재되는 데이터가 없는 관계 유형', value: `${fmtInt(schema.relations.filter((r) => !r.loaded).length)}개` },
        ]}
      />
      <div className="mt-6 flex flex-wrap items-start gap-4">
        <p className="min-w-0 max-w-3xl flex-1 text-sm leading-6 text-ink-400">
          관계 유형마다 연결하는 클래스, 관계를 만드는 근거, 관계에 저장하는 속성을 표시합니다.
          관계의 방향은 출발 클래스에서 도착 클래스입니다.
        </p>
        <FilterBox value={filter} onChange={setFilter} placeholder="관계 유형 또는 클래스 이름" label="관계 필터" />
      </div>

      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-ink-500">일치하는 관계가 없습니다</p>
      ) : (
        <div className="card mt-4 overflow-x-auto">
          <table className="table min-w-[960px]">
            <thead>
              <tr>
                <th>관계 유형</th>
                <th>출발 클래스</th>
                <th>도착 클래스</th>
                <th>근거</th>
                <th>관계 속성</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => <RelationRow key={r.rel} relation={r} />)}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
