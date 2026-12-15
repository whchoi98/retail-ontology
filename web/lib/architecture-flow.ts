// The architecture map of /ops/architecture: what is deployed (components, the
// lines between them) and how a request moves through it (flows, one step at a
// time).
//
// The map itself is data in `architecture-flow.json`, so it is checked like
// data: every line is horizontal or vertical, ends on the component it names
// and crosses no other component; every step names components and lines that
// exist; every file in the component table exists; every limit a step quotes is
// the one the code states (tests/test_architecture_flow.py). When a route, a
// limit or a model changes, change the step that says it.
//
// This file adds the types, the three ways the map can be lit (a flow, one step
// of it, one component) and the one line of live state per component.
import raw from './architecture-flow.json';
import { PROBE_REASON } from '@/lib/ops-client';
import type { InfraStatus, ProbeError } from '@/lib/ops-client';

export type NodeId = string;
export type EdgeId = string;
export type Point = [number, number];

export type MapNode = {
  id: NodeId;
  title: string;
  /** One line under the title: what it is here. */
  sub: string;
  x: number;
  y: number;
  w: number;
  h: number;
  /** What it does in this system: the component table and the detail card. */
  does: string;
  /** Where it is defined, repo-relative. */
  source: string[];
  /** Drawn with a dashed outline: deployed, and known not to answer. */
  degraded?: boolean;
};

export type MapZone = { id: string; title: string; x: number; y: number; w: number; h: number };

export type MapEdge = {
  id: EdgeId;
  from: NodeId;
  to: NodeId;
  /** Corner points from `from` to `to`; each segment is horizontal or vertical. */
  points: Point[];
  /** A side path (sign-in, the edge function), not the request path itself. */
  aux?: boolean;
};

/** `fwd` is a call from the line's `from` to its `to`; `back` is the answer
 *  returning along the same line. */
export type StepEdge = { id: EdgeId; dir: 'fwd' | 'back' };
export type Fact = { label: string; value: string };

export type FlowStep = {
  title: string;
  /** What the code does at this step. Backticks mark code. */
  text: string;
  nodes: NodeId[];
  edges: StepEdge[];
  /** Limits and settings read from the code, never estimated. */
  facts?: Fact[];
};

export type Flow = {
  id: string;
  title: string;
  summary: string;
  /** The page where this flow can be tried. */
  href?: string;
  hrefLabel?: string;
  steps: FlowStep[];
};

type ArchitectureData = {
  map: { width: number; height: number; stepMs: number };
  nodes: MapNode[];
  zones: MapZone[];
  edges: MapEdge[];
  flows: Flow[];
};

const data = raw as ArchitectureData;

export const MAP_W = data.map.width;
export const MAP_H = data.map.height;
/** How long a step stays on screen while a flow is playing. */
export const STEP_MS = data.map.stepMs;

export const NODES: MapNode[] = data.nodes;
export const ZONES: MapZone[] = data.zones;
export const EDGES: MapEdge[] = data.edges;
export const FLOWS: Flow[] = data.flows;

const NODE_BY_ID = new Map(NODES.map((n) => [n.id, n]));

export function nodeById(id: NodeId): MapNode | undefined {
  return NODE_BY_ID.get(id);
}

/** How one element is drawn. `fwd` / `back` are a line with the request or the
 *  answer moving along it; `on` is lit without motion; `dim` is out of the picture. */
export type NodeState = 'on' | 'dim';
export type EdgeState = 'fwd' | 'back' | 'on' | 'dim';
export type MapState = { nodes: Record<NodeId, NodeState>; edges: Record<EdgeId, EdgeState> };

function blank(): MapState {
  const nodes: Record<NodeId, NodeState> = {};
  const edges: Record<EdgeId, EdgeState> = {};
  for (const n of NODES) nodes[n.id] = 'dim';
  for (const e of EDGES) edges[e.id] = 'dim';
  return { nodes, edges };
}

/** A flow as a whole: everything it uses is lit, nothing moves. */
export function flowState(flow: Flow): MapState {
  const state = blank();
  for (const step of flow.steps) {
    for (const id of step.nodes) state.nodes[id] = 'on';
    for (const e of step.edges) state.edges[e.id] = 'on';
  }
  return state;
}

/** One step of a flow: its components lit, its lines moving, the rest dimmed.
 *  An index outside the flow is the flow as a whole. */
export function stepState(flow: Flow, index: number): MapState {
  const step = flow.steps[index];
  if (!step) return flowState(flow);
  const state = blank();
  for (const id of step.nodes) state.nodes[id] = 'on';
  for (const e of step.edges) state.edges[e.id] = e.dir;
  return state;
}

/** One component: the node, what it is connected to and the lines between them. */
export function nodeState(id: NodeId): MapState {
  const state = blank();
  state.nodes[id] = 'on';
  for (const e of EDGES) {
    if (e.from !== id && e.to !== id) continue;
    state.edges[e.id] = 'on';
    state.nodes[e.from] = 'on';
    state.nodes[e.to] = 'on';
  }
  return state;
}

/** The flows a component takes part in, in the order they are listed. */
export function flowsOf(id: NodeId): Flow[] {
  return FLOWS.filter((f) => f.steps.some((s) => s.nodes.includes(id)));
}

// ─── live state ─────────────────────────────────────────────────────────────

export type LiveTone = 'ok' | 'warn' | 'bad' | 'muted';
export type LiveValue = {
  /** The one line drawn on the component. */
  text: string;
  tone: LiveTone;
  /** Why the value could not be read, as a sentence, for the detail card. */
  reason?: string;
};

/** `PROBE_REASON` is a sentence; a component has room for two or three words. */
const SHORT_REASON: Record<ProbeError, string> = {
  access_denied: '권한 없음',
  not_configured: '설정 안 됨',
  not_found: '찾지 못함',
  unreachable: '응답 없음',
  error: '조회 오류',
};

const unread = (reason: ProbeError): LiveValue => ({
  text: SHORT_REASON[reason],
  tone: 'warn',
  reason: PROBE_REASON[reason],
});

function stateTone(state: string, steady: string[]): LiveTone {
  if (steady.includes(state)) return 'ok';
  return /fail|inaccessible|incompatible|inactive/i.test(state) ? 'bad' : 'warn';
}

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** `global.anthropic.claude-sonnet-5-5` reads `claude-sonnet-5-5` on a component. */
function shortModel(id: string): string {
  return id.replace(/^(global|apac|us|eu)\./, '').replace(/^(anthropic|cohere|amazon)\./, '');
}

/** What `/api/ops/resources` says about each component, as the one line drawn
 *  on it. A group the API could not read shows the reason, never a zero. A
 *  component the status says nothing about has no entry. */
export function liveValues(status: InfraStatus | null | undefined): Record<NodeId, LiveValue> {
  const out: Record<NodeId, LiveValue> = {};
  if (!status) return out;

  if (status.compute.error) {
    out.web = unread(status.compute.error);
    out.api = unread(status.compute.error);
  } else {
    for (const id of ['web', 'api']) {
      const svc = status.compute.services.find((s) => s.name.endsWith(`-${id}`));
      if (!svc || !num(svc.running) || !num(svc.desired)) continue;
      out[id] = {
        text: `태스크 ${svc.running} / ${svc.desired}`,
        tone: svc.desired > 0 && svc.running === svc.desired ? 'ok' : 'warn',
      };
    }
  }

  const clusters: [NodeId, InfraStatus['graph']][] = [
    ['neptune', status.graph],
    ['aurora', status.documents],
  ];
  for (const [id, cluster] of clusters) {
    if (cluster.error) {
      out[id] = unread(cluster.error);
    } else if (cluster.status) {
      const capacity = num(cluster.current_capacity)
        ? `, ${cluster.current_capacity} ${cluster.capacity_unit}`
        : '';
      out[id] = { text: `${cluster.status}${capacity}`, tone: stateTone(cluster.status, ['available']) };
    }
  }

  if (status.search.error) {
    out.aoss = unread(status.search.error);
  } else if (status.search.status) {
    const count = num(status.search.doc_count)
      ? `, 문서 ${status.search.doc_count.toLocaleString('ko-KR')}건`
      : '';
    out.aoss = { text: `${status.search.status}${count}`, tone: stateTone(status.search.status, ['ACTIVE']) };
  }

  if (status.edge.error) {
    out.cloudfront = unread(status.edge.error);
  } else if (status.edge.status) {
    out.cloudfront = { text: status.edge.status, tone: stateTone(status.edge.status, ['Deployed']) };
  }

  if (status.auth.error) {
    out.cognito = unread(status.auth.error);
  } else if (num(status.auth.estimated_users)) {
    out.cognito = { text: `사용자 ${status.auth.estimated_users.toLocaleString('ko-KR')}명`, tone: 'muted' };
  }

  // Settings, not a live read: what the API is configured to call. Whether the
  // call succeeds is not something this status knows.
  const unset: LiveValue = { text: SHORT_REASON.not_configured, tone: 'warn', reason: PROBE_REASON.not_configured };
  if (status.ai.chat_model) out.sonnet = { text: shortModel(status.ai.chat_model), tone: 'muted' };
  if (status.ai.embed_model) out.embed = { text: shortModel(status.ai.embed_model), tone: 'muted' };
  out.guardrail = status.ai.guardrail_id
    ? { text: status.ai.guardrail_version ? `버전 ${status.ai.guardrail_version}` : '설정됨', tone: 'muted' }
    : unset;
  out.kb = status.ai.kb_id ? { text: '설정됨', tone: 'muted' } : unset;
  out.memory = status.ai.memory_id ? { text: '설정됨', tone: 'muted' } : unset;

  return out;
}
