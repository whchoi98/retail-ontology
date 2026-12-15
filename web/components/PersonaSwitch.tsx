'use client';

// Global persona switch, top-right of every page (floated over the page
// header by the root layout). The list is loaded on first open: the 5 spine
// personas and the narrative personas bridged to them (`segment_eligible`),
// so any choice returns members on the member-based scenarios (I–M).

import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, UserRound, X } from 'lucide-react';

import * as api from '@/lib/api-client';
import { useActivePersona, type ActivePersona } from '@/lib/persona-context';

type PersonaItem = {
  persona_id: string;
  label: string;
  is_spine: boolean;
};

export function PersonaSwitch() {
  const { active, setActive } = useActivePersona();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<PersonaItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const popRef = useRef<HTMLDivElement | null>(null);

  // Lazy-load on first open; `retry` clears the error and loads again.
  useEffect(() => {
    if (!open || list || error) return;
    let cancelled = false;
    api.listPersonas(50, { segment_eligible: true })
      .then((res) => {
        if (cancelled) return;
        const items: PersonaItem[] = res.items.map((p) => ({
          persona_id: String(p.persona_id),
          label: String(p.label_ko || p.persona_id),
          is_spine: Boolean(p.is_spine),
        }));
        // Spine first, then the bridged narratives by id.
        items.sort((a, b) => {
          if (a.is_spine !== b.is_spine) return a.is_spine ? -1 : 1;
          return a.persona_id.localeCompare(b.persona_id);
        });
        setList(items);
      })
      .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : '목록을 불러오지 못했습니다'); });
    return () => { cancelled = true; };
  }, [open, list, error]);

  // Close when focus leaves the widget (outside click, Tab away) and on Escape.
  const handleBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!popRef.current?.contains(e.relatedTarget as Node)) setOpen(false);
  };
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') setOpen(false);
  };

  const needle = filter.trim();
  const filtered = (list ?? []).filter(
    (p) => !needle || p.label.includes(needle) || p.persona_id.includes(needle),
  );
  const spine = filtered.filter((p) => p.is_spine);
  const narrative = filtered.filter((p) => !p.is_spine);
  const pick = (p: PersonaItem) => {
    setActive({ id: p.persona_id, label: p.label });
    setOpen(false);
  };

  return (
    <div className="relative flex items-center gap-1" ref={popRef} onBlur={handleBlur} onKeyDown={handleKeyDown}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={active ? `페르소나 선택, 현재 ${active.label}` : '페르소나 선택'}
        className="btn btn-secondary btn-sm"
      >
        <UserRound strokeWidth={1.5} />
        <span className="max-w-28 truncate">{active ? active.label : '페르소나 선택'}</span>
        <ChevronDown strokeWidth={1.5} className={`text-ink-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {active && (
        <button
          type="button"
          onClick={() => setActive(null)}
          aria-label="페르소나 해제"
          title="페르소나 해제"
          className="btn btn-ghost btn-sm w-8 px-0"
        >
          <X strokeWidth={1.5} />
        </button>
      )}

      {open && (
        <div className="pop-in absolute right-0 top-full mt-2 w-80 rounded-lg border border-ink-700 bg-ink-900 shadow-[0_8px_24px_rgb(0_0_0/0.4)] z-50">
          <div className="p-2 border-b border-ink-700">
            <input
              autoFocus
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="이름이나 ID로 찾기"
              aria-label="페르소나 찾기"
              className="field field-sm"
            />
          </div>
          <div className="max-h-96 overflow-y-auto p-1">
            {error && (
              <div className="p-2 space-y-2">
                <p className="notice notice-bad">페르소나 목록을 불러오지 못했습니다: {error}</p>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setError(null)}>
                  다시 시도
                </button>
              </div>
            )}
            {!list && !error && <div className="px-2 py-3 text-xs text-ink-500">불러오는 중</div>}
            {list && filtered.length === 0 && (
              <div className="px-2 py-3 text-xs text-ink-500">일치하는 페르소나가 없습니다</div>
            )}
            {spine.length > 0 && (
              <>
                <div className="label px-2 pt-2 pb-1">기준 페르소나</div>
                {spine.map((p) => <PersonaRow key={p.persona_id} p={p} active={active} onSelect={() => pick(p)} />)}
              </>
            )}
            {narrative.length > 0 && (
              <>
                <div className="label px-2 pt-3 pb-1">서술형 페르소나</div>
                {narrative.map((p) => <PersonaRow key={p.persona_id} p={p} active={active} onSelect={() => pick(p)} />)}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function PersonaRow({ p, active, onSelect }: { p: PersonaItem; active: ActivePersona; onSelect: () => void }) {
  const isActive = active?.id === p.persona_id;
  return (
    <button
      type="button"
      onClick={onSelect}
      className={[
        'w-full h-8 px-2 rounded-md text-left text-sm flex items-center gap-2 transition-colors',
        isActive ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:bg-ink-800 hover:text-ink-100',
      ].join(' ')}
    >
      <span className="min-w-0 flex-1 truncate">{p.label}</span>
      <span className="shrink-0 font-mono text-2xs text-ink-500">{p.persona_id}</span>
      {isActive && <Check className="w-4 h-4 shrink-0 text-accent-300" strokeWidth={1.5} aria-label="선택됨" />}
    </button>
  );
}
