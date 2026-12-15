'use client';

// The register of competency questions: a text filter, a status filter and a
// role filter over the list. The filters stay on this side: they change what is
// listed, never what is stored.

import { useMemo, useState } from 'react';
import { Plus } from 'lucide-react';

import { RunBadge, StatusBadge, roleKo } from '@/components/cq/parts';
import { CQ_ROLES, CQ_STATUS_KO, type Cq, type CqRole, type CqStatus } from '@/lib/definitions-client';

const STATUSES = Object.keys(CQ_STATUS_KO) as CqStatus[];
type RoleFilter = 'all' | 'none' | CqRole;

interface Props {
  cqs: Cq[];
  /** The open question's id (or the marker of a new one). */
  selected: string | null;
  /** The question a verification is running on right now. */
  runningOn: string | null;
  /** A write is in flight: the editor must not be pointed elsewhere under it. */
  disabled: boolean;
  onOpen: (doc: Cq) => void;
  onNew: () => void;
}

export function CqRegister({ cqs, selected, runningOn, disabled, onOpen, onNew }: Props) {
  const [status, setStatus] = useState<'all' | CqStatus>('all');
  const [role, setRole] = useState<RoleFilter>('all');
  const [query, setQuery] = useState('');

  const counts = useMemo(() => {
    const out: Record<CqStatus, number> = { draft: 0, review: 0, approved: 0, retired: 0 };
    for (const c of cqs) out[c.status] += 1;
    return out;
  }, [cqs]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return cqs.filter((c) => {
      if (status !== 'all' && c.status !== status) return false;
      if (role === 'none' ? c.role !== null : role !== 'all' && c.role !== role) return false;
      return needle === '' || c.question.toLowerCase().includes(needle) || c.id.toLowerCase().includes(needle);
    });
  }, [cqs, status, role, query]);

  return (
    <aside className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <input
          type="search"
          aria-label="질문 찾기"
          className="field min-w-0 flex-1"
          placeholder="질문 또는 id로 찾기"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button type="button" className="btn btn-secondary shrink-0" disabled={disabled} onClick={onNew}>
          <Plus strokeWidth={1.5} aria-hidden /> 새 질문
        </button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <select
          aria-label="상태로 거르기"
          className="field"
          value={status}
          onChange={(e) => setStatus(e.target.value as 'all' | CqStatus)}
        >
          <option value="all">모든 상태 {cqs.length}건</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{CQ_STATUS_KO[s]} {counts[s]}건</option>
          ))}
        </select>
        <select
          aria-label="역할로 거르기"
          className="field"
          value={role}
          onChange={(e) => setRole(e.target.value as RoleFilter)}
        >
          <option value="all">모든 역할</option>
          {CQ_ROLES.map((r) => <option key={r.id} value={r.id}>{r.ko}</option>)}
          <option value="none">역할 지정 안 함</option>
        </select>
      </div>

      <ul className="card max-h-[48rem] space-y-0.5 overflow-y-auto p-1" aria-label="역량 질문 목록">
        {cqs.length === 0 && (
          <li className="px-3 py-3 text-xs text-ink-500">등록된 질문이 없습니다. 오른쪽에서 첫 질문을 만드세요</li>
        )}
        {cqs.length > 0 && shown.length === 0 && (
          <li className="px-3 py-3 text-xs text-ink-500">조건에 맞는 질문이 없습니다</li>
        )}
        {shown.map((c) => {
          const active = c.id === selected;
          return (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onOpen(c)}
                disabled={disabled}
                aria-current={active ? 'true' : undefined}
                className={`w-full rounded-md px-3 py-2 text-left transition-colors disabled:cursor-not-allowed ${
                  active ? 'bg-ink-800' : 'hover:bg-ink-800'
                }`}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <span className="sku-tag">{c.id}</span>
                  <StatusBadge status={c.status} />
                  {runningOn === c.id
                    ? <span className="live-dot" role="img" aria-label="검증하는 중" />
                    : <RunBadge run={c.last_run} />}
                  <span className="ml-auto text-2xs text-ink-500">{c.role ? roleKo(c.role) : ''}</span>
                </span>
                <span className={`mt-1.5 line-clamp-2 text-sm leading-5 ${active ? 'text-ink-100' : 'text-ink-300'}`}>
                  {c.question}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      <p className="font-mono text-2xs text-ink-500">
        {shown.length === cqs.length ? `${cqs.length}건` : `${cqs.length}건 중 ${shown.length}건`}
      </p>
    </aside>
  );
}
