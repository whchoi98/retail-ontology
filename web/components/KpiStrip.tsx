// A row of figures: label, number, and what changed. Numbers only — no
// sparklines or icons. A long value (a supplier name, a figure with its unit)
// steps down a size and takes two columns, so the cards of a row keep one
// height; if it still doesn't fit it truncates and the tooltip has the rest.
// The row has as many columns as figures — four KPIs leave no empty fifth.
export function KpiStrip({ kpis }: { kpis: { label: string; value: string; delta?: string }[] }) {
  return (
    <div className="grid grid-cols-2 gap-3 md:grid-cols-none md:grid-flow-col md:auto-cols-fr">
      {kpis.map((k, i) => (
        <div key={i} className={`card p-4 min-w-0 ${k.value.length > 14 ? 'col-span-2' : ''}`}>
          <div className="text-xs text-ink-500">{k.label}</div>
          <div
            className={`mt-1 h-8 flex items-end font-medium text-ink-100 ${k.value.length > 8 ? 'text-base leading-6' : 'text-2xl leading-8'}`}
            title={k.value}
          >
            <span className="truncate">{k.value}</span>
          </div>
          {k.delta && <div className="mt-1 text-xs leading-4 text-ink-400 truncate" title={k.delta}>{k.delta}</div>}
        </div>
      ))}
    </div>
  );
}
