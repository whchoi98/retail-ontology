'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';

import * as api from '@/lib/api-client';
import { PageHeader } from '@/components/PageHeader';
import { fmtInt } from '@/lib/format';
import { useLatestRequest } from '@/lib/use-latest-request';

type MappingFile = { file: string; rows: number };

// The API returns at most this many rows of a file (`limit`).
const TABLE_LIMIT = 500;

// Both panes end at the bottom of the viewport: 56px header + 24px padding
// above and below. The table scrolls inside its pane so its header stays put.
const PANE_HEIGHT = 'lg:h-[calc(100vh-6.5rem)]';

/** Columns that hold an identifier or a standard code (GS1 brick, region code,
 *  an INCI name used as the key). Their cells wear the id tag. */
function isCodeColumn(name: string): boolean {
  return /(_code|_id)$/.test(name) || name === 'inci_name';
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export default function StandardsPage() {
  const [files, setFiles] = useState<MappingFile[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [table, setTable] = useState<api.StandardsTableResponse | null>(null);
  const [tableError, setTableError] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const beginList = useLatestRequest();
  const beginTable = useLatestRequest();

  const loadFiles = useCallback(async () => {
    const isLatest = beginList();
    setListError(null);
    try {
      const r = await api.ontologyStandards();
      if (!isLatest()) return;
      const items = r.items as MappingFile[];
      setFiles(items);
      setSelected((current) => current ?? items[0]?.file ?? null);
    } catch (e) {
      if (isLatest()) setListError(message(e));
    }
  }, [beginList]);

  // A file picked while another is still loading replaces it: the slower
  // response can no longer put the wrong table under the selected name.
  const loadTable = useCallback(async (file: string) => {
    const isLatest = beginTable();
    setTable(null);
    setTableError(null);
    try {
      const t = await api.ontologyStandardsTable(file, TABLE_LIMIT);
      if (isLatest()) setTable(t);
    } catch (e) {
      if (isLatest()) setTableError(message(e));
    }
  }, [beginTable]);

  useEffect(() => { loadFiles(); }, [loadFiles]);
  useEffect(() => { if (selected) loadTable(selected); }, [selected, loadTable]);

  const rows = useMemo(() => {
    const all = table?.rows ?? [];
    const needle = filter.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((r) => Object.values(r).some((v) => (v ?? '').toLowerCase().includes(needle)));
  }, [table, filter]);

  const fileRows = files?.find((f) => f.file === selected)?.rows ?? 0;
  const truncated = table !== null && fileRows > table.rows.length;

  return (
    <>
      <PageHeader
        title="표준 매핑"
        meta="합성 데이터 생성기가 읽는 매핑 CSV, GS1 GPC와 식약처 식품유형, INCI 한글 성분명, 행정구역"
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
        <aside className={`card flex flex-col overflow-hidden ${PANE_HEIGHT}`}>
          <div className="flex items-baseline gap-2 border-b border-ink-700 px-4 py-3">
            <h2 className="label">매핑 파일</h2>
            {files && <span className="font-mono text-2xs text-ink-500">{files.length}개</span>}
          </div>

          {listError && (
            <div className="p-4">
              <div className="notice notice-bad flex flex-col items-start gap-2" role="alert">
                <span className="break-words">파일 목록을 불러오지 못했습니다. {listError}</span>
                <button type="button" onClick={loadFiles} className="btn btn-sm btn-secondary">
                  다시 시도
                </button>
              </div>
            </div>
          )}

          {!files && !listError && (
            <p className="flex items-center gap-2 p-4 text-xs text-ink-500">
              <span className="live-dot" aria-hidden /> 불러오는 중
            </p>
          )}

          {files && files.length === 0 && (
            <p className="p-4 text-xs leading-5 text-ink-500">매핑 CSV가 없습니다</p>
          )}

          {files && files.length > 0 && (
            <ul className="min-h-0 flex-1 overflow-y-auto p-2">
              {files.map((f) => {
                const on = f.file === selected;
                return (
                  <li key={f.file}>
                    <button
                      type="button"
                      onClick={() => setSelected(f.file)}
                      aria-current={on ? 'true' : undefined}
                      className={[
                        'flex h-12 w-full flex-col justify-center rounded-md px-3 text-left transition-colors',
                        on
                          ? 'bg-ink-800 shadow-[inset_0_1px_0_rgb(255_255_255/0.06)]'
                          : 'hover:bg-ink-800',
                      ].join(' ')}
                    >
                      <span className={`truncate font-mono text-xs ${on ? 'text-ink-100' : 'text-ink-300'}`}>
                        {f.file}
                      </span>
                      <span className="font-mono text-2xs text-ink-500 tabular-nums">{fmtInt(f.rows)}행</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        <section className={`flex min-h-[24rem] min-w-0 flex-col gap-4 ${PANE_HEIGHT}`}>
          {tableError && (
            <div className="notice notice-bad flex items-center gap-3" role="alert">
              <span className="min-w-0 flex-1 break-words">
                {selected} 파일을 불러오지 못했습니다. {tableError}
              </span>
              {selected && (
                <button
                  type="button"
                  onClick={() => loadTable(selected)}
                  className="btn btn-sm btn-secondary shrink-0"
                >
                  다시 시도
                </button>
              )}
            </div>
          )}

          {selected && !table && !tableError && (
            <p className="flex items-center gap-2 text-sm text-ink-500">
              <span className="live-dot" aria-hidden /> {selected} 불러오는 중
            </p>
          )}

          {table && (
            <>
              <div className="flex min-h-8 flex-wrap items-center gap-3">
                <h2 className="min-w-0 truncate font-mono text-sm text-ink-100">{table.file}</h2>
                <span className="font-mono text-2xs text-ink-500 tabular-nums">
                  {filter.trim()
                    ? `${fmtInt(table.rows.length)}행 중 ${fmtInt(rows.length)}행`
                    : `${fmtInt(table.rows.length)}행`}
                  , {table.columns.length}열
                </span>
                <div className="relative ml-auto w-56">
                  <Search
                    strokeWidth={1.5}
                    className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-500"
                    aria-hidden
                  />
                  <input
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                    placeholder="행 필터"
                    aria-label="행 필터"
                    className="field field-sm pl-8"
                  />
                </div>
              </div>

              {truncated && (
                <p className="notice">
                  전체 {fmtInt(fileRows)}행 중 처음 {fmtInt(table.rows.length)}행만 표시합니다
                </p>
              )}

              <div className="card min-h-0 flex-1 overflow-auto">
                <table className="table">
                  <thead>
                    <tr>
                      {table.columns.map((c) => (
                        <th
                          key={c}
                          // A collapsed border scrolls away from a sticky cell; the inset shadow is the hairline that stays.
                          className="sticky top-0 z-10 bg-ink-900 font-mono shadow-[inset_0_-1px_0_theme(colors.ink.700)]"
                        >
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row, i) => (
                      <tr key={i} className="is-row">
                        {table.columns.map((c) => {
                          const value = row[c];
                          return (
                            <td key={c} className="max-w-xs truncate" title={value || undefined}>
                              {!value ? (
                                <span className="text-ink-500">-</span>
                              ) : isCodeColumn(c) ? (
                                <span className="sku-tag align-middle">{value}</span>
                              ) : (
                                value
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length === 0 && (
                  <p className="p-6 text-center text-xs text-ink-500">
                    {table.rows.length === 0 ? '행이 없는 파일입니다' : '필터에 맞는 행이 없습니다'}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </>
  );
}
