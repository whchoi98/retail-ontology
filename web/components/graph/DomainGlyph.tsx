// The mark of an ontology domain: the shape and colour its nodes have in the
// graph. Used wherever a class is named next to its domain (legend, home,
// schema, object explorer) — never as decoration.

import { SHAPE_PATHS, type Domain } from '@/lib/ontology-meta';

export function DomainGlyph({ domain, size = 12 }: { domain: Pick<Domain, 'shape' | 'color'>; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden className="shrink-0" fill={domain.color}>
      <path d={SHAPE_PATHS[domain.shape]} />
    </svg>
  );
}
