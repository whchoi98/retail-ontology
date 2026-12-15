// Rows a read-only query returned, as a table. Used for a metric run
// (/metrics) and for the sample of rows that broke a rule (/rules).
//
// A column whose every value is a number is right-aligned; a string in a
// column named like an identifier (`sku_id`, `brick_code`) wears the SKU tag.

import { fmtCell, type Row } from '@/lib/definitions-client';

/** Columns that hold an entity id or a standard code. */
const ID_COLUMN = /(^|_)(id|code)$/;

function isNumeric(rows: Row[], column: string): boolean {
  let seen = false;
  for (const row of rows) {
    const v = row[column];
    if (v === null || v === undefined) continue;
    if (typeof v !== 'number') return false;
    seen = true;
  }
  return seen;
}

function Cell({ column, value }: { column: string; value: unknown }) {
  if (typeof value === 'string' && value !== '' && ID_COLUMN.test(column)) {
    return <span className="sku-tag" title={value}>{value}</span>;
  }
  // `labels(n)` comes back as a list of names: read it as names, not as JSON.
  if (Array.isArray(value) && value.every((v) => typeof v === 'string' || typeof v === 'number')) {
    return <>{value.length > 0 ? value.join(', ') : '-'}</>;
  }
  return <>{fmtCell(value)}</>;
}

export function RowsTable({ columns, rows, label }: { columns: string[]; rows: Row[]; label: string }) {
  const numeric = new Set(columns.filter((c) => isNumeric(rows, c)));
  return (
    <div className="max-h-96 overflow-auto rounded-md border border-ink-700">
      <table className="table" aria-label={label}>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" className={numeric.has(c) ? 'num' : 'font-mono'}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {columns.map((c) => (
                <td key={c} className={numeric.has(c) ? 'num' : 'break-words'}>
                  <Cell column={c} value={row[c]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
