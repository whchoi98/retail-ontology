// One format per kind of number, so the same quantity reads the same on every
// page. A missing value is a dash, never "NaN" or "0".

const INT = new Intl.NumberFormat('ko-KR');

type Num = number | null | undefined;

function missing(n: Num): n is null | undefined {
  return n == null || Number.isNaN(n);
}

/** 12,345 */
export function fmtInt(n: Num): string {
  return missing(n) ? '-' : INT.format(Math.round(n));
}

/** 12,345원 */
export function fmtWon(n: Num): string {
  return missing(n) ? '-' : `${INT.format(Math.round(n))}원`;
}

/** 1,234만원 — for totals where the last four digits are noise. */
export function fmtManwon(n: Num): string {
  return missing(n) ? '-' : `${INT.format(Math.round(n / 10_000))}만원`;
}

/** A 0..1 ratio as 12.3%. */
export function fmtPct(ratio: Num, digits = 1): string {
  return missing(ratio) ? '-' : `${(ratio * 100).toFixed(digits)}%`;
}

/** A number that is already a percentage (12.3) as 12.3%. */
export function fmtPercentValue(pct: Num, digits = 1): string {
  return missing(pct) ? '-' : `${pct.toFixed(digits)}%`;
}

/** 12.3km */
export function fmtKm(km: Num, digits = 1): string {
  return missing(km) ? '-' : `${km.toFixed(digits)}km`;
}

/** A plain decimal: 0.123 */
export function fmtDecimal(n: Num, digits = 2): string {
  return missing(n) ? '-' : n.toFixed(digits);
}
