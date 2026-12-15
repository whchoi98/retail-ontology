/**
 * Ops console reads that describe what the demo runs on:
 * `GET /api/ops/resources` (api/services/infra_status.py) and
 * `GET /api/ops/stores` (api/services/store_contents.py).
 *
 * A group with `error` was not read. Its figures are absent, never zero, and
 * the page shows the reason in their place.
 */
import { getJson } from './http';

/** Why a group has no answer. A state of its own, never an empty or zero value. */
export type ProbeError = 'access_denied' | 'not_configured' | 'not_found' | 'unreachable' | 'error';

export const PROBE_REASON: Record<ProbeError, string> = {
  access_denied: 'API 태스크 역할에 이 조회 권한이 없습니다',
  not_configured: '이 환경에 설정되지 않았습니다',
  not_found: '해당 자원을 찾지 못했습니다',
  unreachable: '제한 시간 안에 응답하지 않았습니다',
  error: '조회 중 오류가 발생했습니다',
};

// ─── /ops/resources ─────────────────────────────────────────────────────────

export type EcsServiceStatus = {
  name: string;
  status?: string | null;
  desired?: number | null;
  running?: number | null;
  pending?: number | null;
  rollout_state?: string | null;
  /** `family:revision` */
  task_definition?: string | null;
  /** ISO 8601, UTC */
  deployed_at?: string | null;
};
export type ComputeStatus = {
  cluster?: string | null;
  services: EcsServiceStatus[];
  error?: ProbeError | null;
};
export type ClusterStatus = {
  identifier?: string | null;
  engine?: string | null;
  engine_version?: string | null;
  status?: string | null;
  capacity_unit: 'NCU' | 'ACU';
  min_capacity?: number | null;
  max_capacity?: number | null;
  current_capacity?: number | null;
  /** The cluster answered but its capacity metric did not. */
  current_capacity_error?: ProbeError | null;
  iam_auth?: boolean | null;
  encrypted?: boolean | null;
  error?: ProbeError | null;
};
export type SearchStatus = {
  collection?: string | null;
  status?: string | null;
  type?: string | null;
  standby_replicas?: string | null;
  index?: string | null;
  doc_count?: number | null;
  /** The collection answered but the index count did not, or the other way round. */
  doc_count_error?: ProbeError | null;
  error?: ProbeError | null;
};
export type EdgeStatus = {
  status?: string | null;
  enabled?: boolean | null;
  domain_name?: string | null;
  aliases: string[];
  price_class?: string | null;
  http_version?: string | null;
  error?: ProbeError | null;
};
export type AuthStatus = {
  pool_id?: string | null;
  pool_name?: string | null;
  estimated_users?: number | null;
  mfa?: string | null;
  error?: ProbeError | null;
};
/** What the API is configured to call: settings, not a live read. */
export type AiStatus = {
  chat_model: string;
  lite_model: string;
  embed_model: string;
  /** The configured reranker profile, or null when none is configured. The API
   *  does not ask Bedrock whether it exists in the region. */
  rerank_model?: string | null;
  guardrail_id?: string | null;
  guardrail_version?: string | null;
  kb_id?: string | null;
  memory_id?: string | null;
};
export type InfraStatus = {
  /** ISO 8601, UTC: when the reads ran (the API keeps a result for `cache_ttl_s`). */
  checked_at: string;
  cache_ttl_s: number;
  compute: ComputeStatus;
  graph: ClusterStatus;
  documents: ClusterStatus;
  search: SearchStatus;
  edge: EdgeStatus;
  auth: AuthStatus;
  ai: AiStatus;
};

// ─── /ops/stores ────────────────────────────────────────────────────────────

export type GraphClassCount = {
  label: string;
  /** Korean class name; null for a label the registry does not declare. */
  ko?: string | null;
  /** A class a traversal starts from. */
  entry: boolean;
  count: number;
  sample_id?: string | null;
};
export type GraphRelationshipCount = { rel: string; sources: string[]; targets: string[]; count: number };
export type GraphContents = {
  nodes?: number | null;
  edges?: number | null;
  classes: GraphClassCount[];
  relationships: GraphRelationshipCount[];
  error?: ProbeError | null;
};
export type SearchKindCount = { kind: string; count: number };
export type SearchVectorField = {
  field: string;
  dimension?: number | null;
  method?: string | null;
  space_type?: string | null;
  engine?: string | null;
};
export type SearchSample = { id?: string | null; kind?: string | null; name?: string | null; text?: string | null };
export type SearchContents = {
  index?: string | null;
  documents?: number | null;
  /** The kind counts, the vector field and the samples are reads of their own:
   *  each can fail while the document count answered. */
  kinds: SearchKindCount[];
  /** How many documents the kinds were counted over: the kind is not an
   *  indexed field, so it is counted from one bounded read. Less than
   *  `documents` when the index holds more than that read returns. */
  kinds_counted?: number | null;
  kinds_error?: ProbeError | null;
  vector?: SearchVectorField | null;
  vector_error?: ProbeError | null;
  samples: SearchSample[];
  samples_error?: ProbeError | null;
  error?: ProbeError | null;
};
/** Where definitions live. `memory`: the database is not connected, so what is
 *  saved is lost on restart and not shared between API tasks. */
export type StoreBackend = 'postgres' | 'memory';
export type DocumentKindCount = { kind: string; count: number };
export type RecentDocument = {
  kind: string;
  id: string;
  name: string;
  version?: number | null;
  /** ISO 8601, UTC */
  updated_at?: string | null;
};
export type DocumentContents = {
  store?: StoreBackend | null;
  total?: number | null;
  kinds: DocumentKindCount[];
  /** Competency questions per review status. */
  cq_status: Record<string, number>;
  recent: RecentDocument[];
  error?: ProbeError | null;
};
export type StoreContents = {
  /** ISO 8601, UTC: when the reads ran (the API keeps a result for `cache_ttl_s`). */
  checked_at: string;
  cache_ttl_s: number;
  graph: GraphContents;
  search: SearchContents;
  documents: DocumentContents;
};

export const opsResources = (signal?: AbortSignal) => getJson<InfraStatus>('/ops/resources', signal);
export const opsStores = (signal?: AbortSignal) => getJson<StoreContents>('/ops/stores', signal);
