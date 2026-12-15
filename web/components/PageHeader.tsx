// The one header row of every page (56px). It sticks to the top of the
// scroll area and leaves room on the right for the global controls that the
// root layout floats over it (guide + persona switch), so the chrome is a
// single line instead of a global bar stacked on a page bar.
//
// The active persona is not repeated here — the persona switch sits in the
// same row.

interface Props {
  /** Short code shown before the title — a scenario letter (A–M). */
  code?: string;
  title: string;
  /** One quiet line after the title: what the page runs on. Truncated; the
   *  full text stays in the tooltip. */
  meta?: string;
  /** Extra controls, right of the meta line. */
  children?: React.ReactNode;
}

export function PageHeader({ code, title, meta, children }: Props) {
  return (
    <header className="sticky top-0 z-20 h-14 shrink-0 flex items-center gap-3 border-b border-ink-700 bg-ink-950 pl-6 pr-[22rem]">
      {code && <span className="tag">{code}</span>}
      <h1 className="text-base font-medium text-ink-100 whitespace-nowrap">{title}</h1>
      {meta ? (
        <p className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-500" title={meta}>
          {meta}
        </p>
      ) : (
        <div className="flex-1" />
      )}
      {children && <div className="shrink-0 flex items-center gap-2">{children}</div>}
    </header>
  );
}
