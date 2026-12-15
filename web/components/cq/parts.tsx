// Small pieces shared by the competency-question page and its panels: the
// words and the badge for a status and for a verification outcome, the sentence
// for an expectation, and the sample rows of a run.

import {
  CQ_ROLES, CQ_STATUS_KO, columnsOf, fmtCell,
  type CqRole, type CqRun, type CqStatus, type Expectation, type Row, type RunStatus,
} from '@/lib/definitions-client';

// Colour only where it is the state: waiting for review, approved.
const STATUS_BADGE: Record<CqStatus, string> = {
  draft: 'badge',
  review: 'badge badge-warn',
  approved: 'badge badge-ok',
  retired: 'badge',
};

export function StatusBadge({ status }: { status: CqStatus }) {
  return <span className={STATUS_BADGE[status]}>{CQ_STATUS_KO[status]}</span>;
}

/** "상태를 … 바꿈" in the comment a status change leaves. */
export const STATUS_INTO: Record<CqStatus, string> = {
  draft: '초안으로',
  review: '검토 중으로',
  approved: '승인으로',
  retired: '폐기로',
};

/** The button that moves a question from one status to the next. */
export const MOVE_LABEL: Record<CqStatus, Partial<Record<CqStatus, string>>> = {
  draft: { review: '검토 요청', retired: '폐기' },
  review: { approved: '승인', draft: '초안으로 되돌리기', retired: '폐기' },
  approved: { review: '다시 검토', retired: '폐기' },
  retired: { draft: '초안으로 복원' },
};

const RUN: Record<RunStatus, { label: string; badge: string }> = {
  pass: { label: '검증 통과', badge: 'badge badge-ok' },
  fail: { label: '검증 실패', badge: 'badge badge-bad' },
  // Nothing was concluded (no query, no graph, a cut result). Grey on purpose:
  // it must not read as a pass.
  skipped: { label: '검증하지 못함', badge: 'badge' },
  error: { label: '검증 오류', badge: 'badge badge-bad' },
};

export function RunBadge({ run }: { run: Pick<CqRun, 'status'> | null | undefined }) {
  if (!run) return <span className="text-2xs text-ink-500">검증 전</span>;
  return <span className={RUN[run.status].badge}>{RUN[run.status].label}</span>;
}

export const STAGE_KO = { ontology: '온톨로지 단계', data: '데이터 단계' } as const;

export function roleKo(role: CqRole | null | undefined): string {
  return CQ_ROLES.find((r) => r.id === role)?.ko ?? '역할 지정 안 함';
}

export const EXPECT_KO: Record<Expectation['kind'], string> = {
  min_rows: '결과가 N행 이상',
  max_rows: '결과가 N행 이하',
  contains: '결과에 값 포함',
};

/** The expectation as one sentence, with its number or text filled in. */
export function expectationText(e: Expectation): string {
  if (e.kind === 'contains') return `결과에 '${e.text}' 포함`;
  if (e.kind === 'max_rows') return e.value === 0 ? '결과가 없어야 함' : `결과가 ${e.value}행 이하`;
  return `결과가 ${e.value}행 이상`;
}

/** The first rows a verification returned (the API keeps at most three). */
export function SampleTable({ rows }: { rows: Row[] }) {
  const columns = columnsOf(rows);
  if (columns.length === 0) {
    return (
      <pre className="max-h-40 overflow-auto rounded-md border border-ink-700 bg-ink-975 p-2 font-mono text-2xs leading-4 text-ink-400">
        {rows.map((row) => JSON.stringify(row)).join('\n')}
      </pre>
    );
  }
  return (
    <div className="overflow-x-auto rounded-md border border-ink-700 bg-ink-975">
      <table className="table">
        <thead>
          <tr>{columns.map((c) => <th key={c} className="font-mono">{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td
                  key={c}
                  className={typeof row[c] === 'number' ? 'num' : 'max-w-xs break-words font-mono text-ink-300'}
                >
                  {fmtCell(row[c])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
