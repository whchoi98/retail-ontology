'use client';

// Code knowledge graph: embeds the static bundle in web/public/codegraph/.
// `scripts/refresh_codegraph.sh` regenerates it: graphify extracts the graph
// from the source tree without an LLM, then Bedrock Sonnet names and describes
// each community. The result is committed and shipped in the web image.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, FileText, Maximize2, Minimize2 } from 'lucide-react';

import { PageHeader } from '@/components/PageHeader';
import { fmtInt } from '@/lib/format';
import { useLatestRequest } from '@/lib/use-latest-request';

// graphify's manifest is unversioned: newer outputs carry roll-ups, older ones
// are only `{ <path>: { mtime, hash } }` entries.
type Manifest = Record<string, unknown>;

type CommunityLabels = Record<string, string>;

type CommunityMeta = {
  label: string;
  description: string;
  key_concepts: string[];
  top_files: string[];
  node_count: number;
};

type CommunityMetaMap = Record<string, CommunityMeta>;

/** What the page reads from graph.json: totals and the size of each community. */
type GraphSummary = {
  nodes: number;
  edges: number;
  commit?: string;
  sizes: Record<string, number>;
};

const STATIC_BASE = '/codegraph';

async function fetchJson<T>(name: string): Promise<T> {
  const res = await fetch(`${STATIC_BASE}/${name}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${name} ${res.status}`);
  return res.json() as Promise<T>;
}

/** Optional sidecar: a missing or broken file is the same as none. */
async function fetchOptional<T>(name: string): Promise<T | null> {
  try {
    return await fetchJson<T>(name);
  } catch {
    return null;
  }
}

function summarize(graph: unknown): GraphSummary | null {
  const g = graph as {
    nodes?: { community?: unknown }[];
    links?: unknown[];
    edges?: unknown[];
    built_at_commit?: unknown;
  } | null;
  if (!g || !Array.isArray(g.nodes)) return null;
  const sizes: Record<string, number> = {};
  for (const n of g.nodes) {
    const cid = String(n.community ?? '');
    if (cid) sizes[cid] = (sizes[cid] ?? 0) + 1;
  }
  const links = Array.isArray(g.links) ? g.links : Array.isArray(g.edges) ? g.edges : [];
  return {
    nodes: g.nodes.length,
    edges: links.length,
    commit: typeof g.built_at_commit === 'string' ? g.built_at_commit : undefined,
    sizes,
  };
}

function numberAt(manifest: Manifest, ...keys: string[]): number | undefined {
  for (const k of keys) {
    const v = manifest[k];
    if (typeof v === 'number') return v;
  }
  return undefined;
}

/** Figures for the stat row. The manifest's roll-ups win when it has them;
 *  otherwise the totals come from graph.json and the file count from the
 *  manifest's per-file entries. */
function buildStats(
  manifest: Manifest | null, graph: GraphSummary | null, labels: CommunityLabels | null,
): [string, string][] {
  const stats: [string, string][] = [];
  const nodes = (manifest && numberAt(manifest, 'total_nodes', 'node_count')) ?? graph?.nodes;
  const edges = (manifest && numberAt(manifest, 'total_edges', 'edge_count')) ?? graph?.edges;
  const communities = (manifest && numberAt(manifest, 'total_communities', 'community_count'))
    ?? (labels ? Object.keys(labels).length : undefined);
  let files = manifest ? numberAt(manifest, 'files_processed', 'file_count') : undefined;
  if (files == null && manifest) {
    const entries = Object.values(manifest)
      .filter((v) => v !== null && typeof v === 'object' && 'mtime' in v).length;
    if (entries > 0) files = entries;
  }
  if (nodes != null) stats.push(['노드', fmtInt(nodes)]);
  if (edges != null) stats.push(['관계', fmtInt(edges)]);
  if (communities != null) stats.push(['커뮤니티', fmtInt(communities)]);
  if (files != null) stats.push(['파일', fmtInt(files)]);
  const commit = (manifest && typeof manifest.source_commit === 'string' ? manifest.source_commit : undefined)
    ?? graph?.commit;
  if (commit) stats.push(['커밋', commit.slice(0, 8)]);
  return stats;
}

export default function CodeGraphPage() {
  const [manifest, setManifest] = useState<Manifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [labels, setLabels] = useState<CommunityLabels | null>(null);
  const [meta, setMeta] = useState<CommunityMetaMap | null>(null);
  const [graph, setGraph] = useState<GraphSummary | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [showCommunities, setShowCommunities] = useState(false);
  const [frameReady, setFrameReady] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const begin = useLatestRequest();

  const load = useCallback(() => {
    const isLatest = begin();
    setManifestError(null);
    fetchJson<Manifest>('manifest.json')
      .then((d) => { if (isLatest()) setManifest(d); })
      .catch((e) => { if (isLatest()) setManifestError(e instanceof Error ? e.message : String(e)); });
    // The three below are optional: without them the page still shows the graph.
    fetchOptional<CommunityLabels>('community_labels.json')
      .then((d) => { if (d && isLatest()) setLabels(d); });
    fetchOptional<CommunityMetaMap>('community_meta.json')
      .then((d) => { if (d && isLatest()) setMeta(d); });
    fetchOptional<unknown>('graph.json')
      .then((d) => { const s = summarize(d); if (s && isLatest()) setGraph(s); });
  }, [begin]);

  useEffect(() => { load(); }, [load]);

  // Esc leaves the full-screen view. Focus is usually inside the graph, whose
  // key events never reach this window; the bundle is same-origin, so listen
  // in the frame as well, and again once it has loaded (a load replaces its window).
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFullscreen(false); };
    window.addEventListener('keydown', onKey);
    let inner: Window | null = null;
    try {
      inner = frameRef.current?.contentWindow ?? null;
      inner?.addEventListener('keydown', onKey);
    } catch {
      inner = null;
    }
    return () => {
      window.removeEventListener('keydown', onKey);
      try { inner?.removeEventListener('keydown', onKey); } catch { /* frame is gone */ }
    };
  }, [fullscreen, frameReady]);

  const stats = useMemo(() => buildStats(manifest, graph, labels), [manifest, graph, labels]);

  return (
    <>
      <PageHeader
        title="코드 지식 그래프"
        meta="graphify가 이 저장소의 코드와 문서에서 추출한 그래프, 커뮤니티 이름과 설명은 Bedrock Sonnet"
      />

      {/* Fills the viewport under the 56px header, so the graph pane is as tall as the window allows. */}
      <div className="flex h-[calc(100vh-3.5rem)] min-h-[36rem] flex-col gap-4 px-6 py-6">
        <div className="flex flex-wrap items-center gap-2">
          {stats.map(([name, value]) => (
            <span key={name} className="tag">
              {name} <span className="text-ink-100 tabular-nums">{value}</span>
            </span>
          ))}

          <div className="ml-auto flex items-center gap-2">
            {labels && (
              <button
                type="button"
                onClick={() => setShowCommunities((v) => !v)}
                aria-pressed={showCommunities}
                className={`btn btn-sm btn-secondary ${showCommunities ? 'bg-ink-700 text-ink-50' : ''}`}
                title="커뮤니티의 이름, 설명, 대표 파일 목록"
              >
                커뮤니티 목록
              </button>
            )}
            <button
              type="button"
              onClick={() => setFullscreen(true)}
              className="btn btn-sm btn-secondary"
              title="그래프를 창 전체에 표시합니다. Esc로 돌아옵니다"
            >
              <Maximize2 strokeWidth={1.5} aria-hidden /> 전체 화면
            </button>
            <a
              href={`${STATIC_BASE}/graph.html`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm btn-ghost"
              title="그래프만 새 탭에서 열기"
            >
              <ExternalLink strokeWidth={1.5} aria-hidden /> 새 탭
            </a>
            <a
              href={`${STATIC_BASE}/GRAPH_REPORT.md`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm btn-ghost"
              title="GRAPH_REPORT.md"
            >
              <FileText strokeWidth={1.5} aria-hidden /> 리포트
            </a>
            <a
              href={`${STATIC_BASE}/graph.json`}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-sm btn-ghost"
              title="graph.json"
            >
              JSON
            </a>
          </div>
        </div>

        <p className="text-xs leading-5 text-ink-400">
          파일, 클래스, 함수와 문서 사이의 포함, 호출, 상속, import 관계를 graphify가 LLM 없이 추출하고, 커뮤니티 이름과
          설명만 Bedrock Sonnet이 미리 작성해 둔 정적 번들입니다. 코드를 바꾼 뒤에는{' '}
          <code className="font-mono text-ink-200">scripts/refresh_codegraph.sh</code>를 실행하고 web 이미지를 다시
          배포해야 반영됩니다.
        </p>

        {manifestError && (
          <div className="notice notice-bad flex items-center gap-3" role="alert">
            <span className="min-w-0 flex-1 break-words">
              그래프 요약 정보를 불러오지 못했습니다. {manifestError}
            </span>
            <button type="button" onClick={load} className="btn btn-sm btn-secondary shrink-0">
              다시 시도
            </button>
          </div>
        )}

        <div className="flex min-h-0 flex-1 gap-4">
          {/* One frame for both views: only the box around it changes, so going
              full screen keeps the zoom and selection instead of reloading. */}
          <div
            className={
              fullscreen
                ? 'fixed inset-0 z-50 flex flex-col bg-ink-975'
                : 'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-ink-700 bg-ink-975'
            }
          >
            {fullscreen && (
              <div className="flex h-10 shrink-0 items-center gap-3 border-b border-ink-700 bg-ink-950 px-4">
                <span className="text-sm text-ink-100">코드 지식 그래프</span>
                <span className="min-w-0 flex-1 truncate font-mono text-2xs text-ink-500">
                  {stats.map(([name, value]) => `${name} ${value}`).join(', ')}
                </span>
                <button
                  type="button"
                  onClick={() => setFullscreen(false)}
                  className="btn btn-sm btn-secondary"
                >
                  <Minimize2 strokeWidth={1.5} aria-hidden /> 전체 화면 끝내기
                  <kbd className="tag">Esc</kbd>
                </button>
              </div>
            )}
            <iframe
              key="graph"
              ref={frameRef}
              title="코드 지식 그래프"
              src={`${STATIC_BASE}/graph.html`}
              onLoad={() => setFrameReady(true)}
              className="block min-h-0 w-full flex-1 border-0"
            />
          </div>

          {showCommunities && labels && (
            <CommunityPanel labels={labels} meta={meta} sizes={graph?.sizes ?? {}} />
          )}
        </div>
      </div>
    </>
  );
}

function CommunityPanel({ labels, meta, sizes }: {
  labels: CommunityLabels;
  meta: CommunityMetaMap | null;
  sizes: Record<string, number>;
}) {
  const [filter, setFilter] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const total = Object.keys(labels).length;

  // Largest first; the filter matches the name, the number and everything in the detail.
  const entries = useMemo(() => {
    const all = Object.entries(labels).map(([cid, label]) => {
      const m = meta?.[cid];
      return {
        cid,
        label,
        size: m?.node_count ?? sizes[cid] ?? 0,
        description: m?.description ?? '',
        concepts: m?.key_concepts ?? [],
        files: m?.top_files ?? [],
      };
    });
    all.sort((a, b) => b.size - a.size);
    const needle = filter.trim().toLowerCase();
    if (!needle) return all;
    return all.filter((e) =>
      e.label.toLowerCase().includes(needle) ||
      e.cid.includes(needle) ||
      e.description.toLowerCase().includes(needle) ||
      e.concepts.some((c) => c.toLowerCase().includes(needle)) ||
      e.files.some((f) => f.toLowerCase().includes(needle)),
    );
  }, [labels, meta, sizes, filter]);

  return (
    <aside className="card flex w-80 shrink-0 flex-col overflow-hidden">
      <div className="flex items-baseline gap-2 border-b border-ink-700 px-4 py-3">
        <h2 className="label">커뮤니티</h2>
        <span className="font-mono text-2xs text-ink-500 tabular-nums">
          {filter.trim() ? `${total}개 중 ${entries.length}개` : `${total}개`}
        </span>
        <span className="ml-auto text-2xs text-ink-500">노드 수</span>
      </div>
      <div className="border-b border-ink-700 p-2">
        <input
          type="text"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="이름, 설명, 파일로 찾기"
          aria-label="커뮤니티 필터"
          className="field field-sm"
        />
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto">
        {entries.map((entry) => {
          const open = openId === entry.cid;
          const hasDetail = !!entry.description || entry.concepts.length > 0 || entry.files.length > 0;
          return (
            <li key={entry.cid} className="border-b border-ink-700 last:border-b-0">
              <button
                type="button"
                onClick={() => setOpenId(open ? null : entry.cid)}
                disabled={!hasDetail}
                aria-expanded={hasDetail ? open : undefined}
                className={`flex h-8 w-full items-center gap-2 px-4 text-left text-xs transition-colors enabled:hover:bg-ink-800 ${
                  open ? 'bg-ink-800' : ''
                }`}
              >
                <span className="w-6 shrink-0 text-right font-mono text-2xs text-ink-500 tabular-nums">
                  {entry.cid}
                </span>
                <span className="min-w-0 flex-1 truncate text-ink-100" title={entry.label}>{entry.label}</span>
                <span className="shrink-0 font-mono text-2xs text-ink-400 tabular-nums">{fmtInt(entry.size)}</span>
              </button>
              {open && hasDetail && (
                <div className="flex flex-col gap-3 border-t border-ink-700 bg-ink-950 px-4 py-3">
                  {entry.description && (
                    <p className="text-xs leading-5 text-ink-200">{entry.description}</p>
                  )}
                  {entry.concepts.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {entry.concepts.map((c) => <span key={c} className="tag">{c}</span>)}
                    </div>
                  )}
                  {entry.files.length > 0 && (
                    <div>
                      <div className="label mb-1">대표 파일</div>
                      <ul className="flex flex-col gap-1 font-mono text-2xs text-ink-400">
                        {entry.files.map((f) => (
                          <li key={f} className="truncate" title={f}>{f}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {entries.length === 0 && (
          <li className="px-4 py-6 text-center text-xs text-ink-500">필터에 맞는 커뮤니티가 없습니다</li>
        )}
      </ul>

      <p className="border-t border-ink-700 px-4 py-2 text-2xs leading-4 text-ink-500">
        {meta
          ? '이름, 설명, 핵심 개념, 대표 파일은 Bedrock Sonnet이 작성했습니다'
          : '이름은 Bedrock Sonnet이 작성했습니다'}
      </p>
    </aside>
  );
}
