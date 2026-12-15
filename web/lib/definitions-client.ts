// Types, requests and small pure helpers for the definition pages: competency
// questions (/cq), the metric store (/metrics), ontology rules (/rules) and the
// declared schema (/schema). The shapes mirror `api/services/{cq,metrics,
// rule_check,ontology_schema,cypher_guard}.py`.

import { ApiError, getJson, sendJson } from './http';
import type { DomainId } from './ontology-meta';
import type { StoreBackend } from './ops-client';

export type { StoreBackend };

// ─── ontology check (cypher_guard.analyze) ──────────────────────────────────

/** The static check of a query against the registry. No graph is asked. */
export interface CypherCheck {
  /** Read-only and names nothing the ontology lacks. False when `empty`. */
  ok: boolean;
  empty: boolean;
  read_only: boolean;
  /** The write clause or procedure call that made it not read-only. */
  blocked_clause: string | null;
  labels: string[];
  rels: string[];
  params: string[];
  unknown_labels: string[];
  unknown_rels: string[];
  /** `(Src)-[:REL]->(Dst)` the registry does not declare in that direction. */
  bad_patterns: string[];
  /** `Label.property` the class does not declare. */
  unknown_props: string[];
  unknown_rel_props: string[];
  /** Declared classes and relationships the loader does not write: the query
   *  is valid and returns nothing. */
  not_loaded: string[];
}

export type Scalar = string | number;

// ─── metric store ───────────────────────────────────────────────────────────

export type ParamType = 'string' | 'integer' | 'number';

export interface MetricParam {
  name: string;
  type: ParamType;
  required: boolean;
  default?: Scalar | null;
  description: string;
  example?: Scalar | null;
}

export interface MetricInput {
  name: string;
  description: string;
  unit: string;
  cypher: string;
  params: MetricParam[];
  keywords: string[];
}

export interface Metric extends MetricInput {
  id: string;
  version: number;
  owner: string;
  /** Shipped with the API: it can be edited, and a restart restores it only
   *  when the store is the in-memory one. */
  builtin: boolean;
  created_at: string;
  updated_at: string;
  check: CypherCheck;
}

export interface MetricList {
  metrics: Metric[];
  count: number;
  store: StoreBackend;
}

export interface MetricValidation {
  ok: boolean;
  problems: string[];
  check: CypherCheck;
}

export type Row = Record<string, unknown>;

export interface MetricRun {
  metric_id: string;
  name: string;
  unit: string;
  version: number;
  params: Record<string, Scalar>;
  columns: string[];
  rows: Row[];
  row_count: number;
  /** `graph_unavailable`: nothing was computed, so no figure is implied. */
  status: 'ok' | 'graph_unavailable' | 'query_error';
  note?: string;
  error?: string;
  truncated?: boolean;
  latency_ms?: number;
}

export const listMetrics = (signal?: AbortSignal) => getJson<MetricList>('/metrics', signal);
export const createMetric = (body: MetricInput & { id: string }) =>
  sendJson<Metric>('POST', '/metrics', body);
export const updateMetric = (id: string, body: MetricInput & { version: number }) =>
  sendJson<Metric>('PUT', `/metrics/${id}`, body);
export const deleteMetric = (id: string) => sendJson<{ deleted: boolean }>('DELETE', `/metrics/${id}`);
export const validateMetric = (body: MetricInput, signal?: AbortSignal) =>
  sendJson<MetricValidation>('POST', '/metrics/validate', body, signal);
export const runMetric = (id: string, params: Record<string, Scalar>, signal?: AbortSignal) =>
  sendJson<MetricRun>('POST', `/metrics/${id}/run`, { params }, signal);

// ─── competency questions ───────────────────────────────────────────────────

export type CqRole = 'md' | 'marketing' | 'logistics' | 'safety' | 'data';
export type CqStatus = 'draft' | 'review' | 'approved' | 'retired';
export type ExpectationKind = 'min_rows' | 'max_rows' | 'contains';

export const CQ_ROLES: readonly { id: CqRole; ko: string }[] = [
  { id: 'md', ko: 'MD' },
  { id: 'marketing', ko: '마케팅' },
  { id: 'logistics', ko: '물류' },
  { id: 'safety', ko: '안전' },
  { id: 'data', ko: '데이터' },
];

export const CQ_STATUS_KO: Record<CqStatus, string> = {
  draft: '초안',
  review: '검토 중',
  approved: '승인',
  retired: '폐기',
};

/** Status changes the API accepts (`TRANSITIONS` in api/services/cq.py). */
export const CQ_TRANSITIONS: Record<CqStatus, readonly CqStatus[]> = {
  draft: ['review', 'retired'],
  review: ['approved', 'draft', 'retired'],
  approved: ['review', 'retired'],
  retired: ['draft'],
};

export interface Expectation {
  kind: ExpectationKind;
  /** Row count for `min_rows` / `max_rows` (0 with `max_rows`: must not exist). */
  value: number;
  /** Text some returned value must contain, for `contains`. */
  text: string;
}

export interface CqInput {
  question: string;
  role: CqRole | null;
  cypher: string;
  params: Record<string, Scalar>;
  expectation: Expectation;
  /** Concepts the question needs and the ontology does not have yet. */
  gaps: string[];
}

export type RunStatus = 'pass' | 'fail' | 'skipped' | 'error';

export interface CqRun {
  at: string;
  by: string;
  status: RunStatus;
  /** Where a failure came from: the registry check or the graph result. */
  stage?: 'ontology' | 'data';
  detail: string;
  row_count?: number;
  latency_ms?: number;
  sample?: Row[];
}

export interface CqComment {
  by: string;
  at: string;
  text: string;
  /** `status`: written by a status change; `to` is the new status. */
  kind: 'comment' | 'status';
  to?: CqStatus;
}

export interface Cq extends CqInput {
  id: string;
  status: CqStatus;
  version: number;
  owner: string;
  builtin: boolean;
  created_at: string;
  updated_at: string;
  approved_by?: string;
  comments: CqComment[];
  /** Newest first, at most 20. */
  runs: CqRun[];
  check: CypherCheck;
  last_run: CqRun | null;
}

export interface CqList {
  cqs: Cq[];
  count: number;
  store: StoreBackend;
}

export interface CqSuggestion {
  question: string;
  /** `rules`: the model did not answer (or the guardrail stepped in) and the
   *  keyword route produced the draft. */
  source: 'model' | 'rules';
  guardrail_blocked: boolean;
  classes: { label: string; ko: string; domain: DomainId; entry: boolean; loaded: boolean; reason: string }[];
  relations: { src: string; rel: string; dst: string }[];
  entry_class: string | null;
  gaps: string[];
  cypher: string;
  params: Record<string, Scalar>;
  check: CypherCheck;
}

export interface CqRunAll {
  total: number;
  pass: number;
  fail: number;
  skipped: number;
  error: number;
  cqs: Cq[];
}

export interface CqCoverage {
  cq_count: number;
  classes: { label: string; ko: string; domain: DomainId; entry: boolean; loaded: boolean; cqs: string[] }[];
  relations: { rel: string; src: string[]; dst: string[]; loaded: boolean; cqs: string[] }[];
  /** Concepts the questions ask for that the ontology does not have. */
  gaps: { name: string; cqs: string[] }[];
  classes_covered: number;
  classes_total: number;
  relations_covered: number;
  relations_total: number;
}

export const listCqs = (signal?: AbortSignal) => getJson<CqList>('/cq', signal);
export const createCq = (body: CqInput) => sendJson<Cq>('POST', '/cq', body);
export const updateCq = (id: string, body: CqInput & { version: number }) =>
  sendJson<Cq>('PUT', `/cq/${id}`, body);
export const deleteCq = (id: string) => sendJson<{ deleted: boolean }>('DELETE', `/cq/${id}`);
export const setCqStatus = (id: string, to: CqStatus, note: string) =>
  sendJson<Cq>('POST', `/cq/${id}/status`, { to, note });
export const addCqComment = (id: string, text: string) =>
  sendJson<Cq>('POST', `/cq/${id}/comments`, { text });
export const runCq = (id: string, signal?: AbortSignal) =>
  sendJson<Cq>('POST', `/cq/${id}/run`, undefined, signal);
export const runAllCqs = (signal?: AbortSignal) =>
  sendJson<CqRunAll>('POST', '/cq/run-all', undefined, signal);
export const suggestCq = (question: string, role: CqRole | null, signal?: AbortSignal) =>
  sendJson<CqSuggestion>('POST', '/cq/suggest', { question, role }, signal);
export const cqCoverage = (signal?: AbortSignal) => getJson<CqCoverage>('/cq/coverage', signal);

// ─── ontology rules ─────────────────────────────────────────────────────────

export type RuleKind = 'range' | 'cardinality' | 'schema' | 'custom';
export type RuleSeverity = 'violation' | 'warning';
export type RuleStatus = 'pass' | 'fail' | 'warn' | 'skipped' | 'error';

export const RULE_KIND_KO: Record<RuleKind, string> = {
  range: '관계 범위',
  cardinality: '개수 제약',
  schema: '스키마',
  custom: '업무 규칙',
};

export interface Rule {
  id: string;
  kind: RuleKind;
  title: string;
  severity: RuleSeverity;
  labels: string[];
  rels: string[];
  /** The form that runs, on Neptune. */
  cypher: string;
  /** Renderings of the same rule; no RDF store is deployed, so neither runs.
   *  Null for the schema and business rules, which are written in openCypher only. */
  sparql: string | null;
  shacl: string | null;
}

export interface RuleResult {
  rule_id: string;
  status: RuleStatus;
  /** Rows the rule returned, capped at 50; `more` says the cap was hit. */
  violations: number;
  more?: boolean;
  sample?: Row[];
  detail?: string;
  latency_ms?: number;
}

export interface RuleRun {
  /** `unavailable`: the graph did not answer, so every rule is `skipped`. */
  graph: 'neptune' | 'unavailable';
  /** Unix seconds. */
  ran_at: number;
  total: number;
  pass: number;
  fail: number;
  warn: number;
  skipped: number;
  error: number;
  results: RuleResult[];
}

export interface RuleList {
  rules: Rule[];
  count: number;
  /** The last run this API task remembers (10 minutes), or null. */
  last_run: RuleRun | null;
}

export const listRules = (signal?: AbortSignal) => getJson<RuleList>('/rules', signal);
export const runRules = (signal?: AbortSignal) => sendJson<RuleRun>('POST', '/rules/run', undefined, signal);

// ─── declared schema (GET /ontology/properties) ─────────────────────────────

export interface FieldRef {
  rel: string;
  target: string;
  /** The field's class is the source of the relationship. */
  outgoing: boolean;
  loaded: boolean;
}

export interface ClassField {
  name: string;
  /** string, integer, number, boolean, date, list[string], … */
  type: string;
  /** Allowed values of an enumerated field. */
  values: string[];
  required: boolean;
  default: string | null;
  /** The business key of the node. */
  identifier: boolean;
  /** `node`: a property on the node. Other values say the loader turns the
   *  field into relationships or leaves it out of the graph. */
  storage: string;
  added_by_loader: boolean;
  note: string | null;
  refs: FieldRef[];
}

export interface OntologyClass {
  label: string;
  ko: string;
  domain: DomainId;
  /** A traversal may start here. */
  entry: boolean;
  /** False: declared, but the loader writes no node of it. */
  loaded: boolean;
  key: string;
  name_field: string;
  source: string;
  fields: ClassField[];
}

export interface RelationPair {
  source: string;
  target: string;
  /** `record.field` holds the id(s) of the other end … */
  record: string;
  field: string;
  /** … or `derived` says how the relationship is made. */
  derived: string;
  loaded: boolean;
}

export interface OntologyRelation {
  rel: string;
  sources: string[];
  targets: string[];
  /** Properties the loader writes on the relationship. */
  props: string[];
  loaded: boolean;
  pairs: RelationPair[];
}

export interface OntologySchema {
  class_count: number;
  property_count: number;
  relation_type_count: number;
  relation_count: number;
  entry_count: number;
  classes: OntologyClass[];
  relations: OntologyRelation[];
}

export const ontologySchema = (signal?: AbortSignal) =>
  getJson<OntologySchema>('/ontology/properties', signal);

// ─── helpers ────────────────────────────────────────────────────────────────

/** What went wrong, in the API's own words where it gave any. */
export interface Failure {
  message: string;
  /** The reasons from a 422, shown as a list under the message. */
  problems: string[];
  /** Someone else saved first (409): the page offers to reload. */
  conflict: boolean;
  /** The document store stopped answering (503). */
  storeDown: boolean;
}

export function failureOf(e: unknown): Failure {
  if (e instanceof ApiError) {
    return {
      message: e.message,
      problems: e.problems,
      conflict: e.status === 409,
      storeDown: e.status === 503,
    };
  }
  return {
    message: e instanceof Error ? e.message : String(e),
    problems: [],
    conflict: false,
    storeDown: false,
  };
}

/** True for the error an aborted request throws: superseded, not failed. */
export function isAbort(e: unknown): boolean {
  return e instanceof DOMException && e.name === 'AbortError';
}

const STRING_LITERAL = /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"/g;
const PARAM = /\$([A-Za-z_]\w*)/g;

/** `$name` parameters a query takes, in order of first use; string literals are
 *  skipped. Mirrors `ontology/cypher_refs.params`, which the API validates against. */
export function cypherParams(cypher: string): string[] {
  const seen: string[] = [];
  for (const m of cypher.replace(STRING_LITERAL, "''").matchAll(PARAM)) {
    if (!seen.includes(m[1])) seen.push(m[1]);
  }
  return seen;
}

/** `2026-12-14T13:24:41Z` becomes `2026-12-14 13:24` (UTC, as stored). */
export function fmtTime(iso: string | undefined | null): string {
  if (!iso) return '-';
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]}` : iso;
}

/** Unix seconds as `2026-12-14 13:24` UTC. */
export function fmtEpoch(seconds: number | undefined | null): string {
  if (!seconds) return '-';
  return fmtTime(new Date(seconds * 1000).toISOString());
}

/** A result cell: numbers keep at most 4 decimals, objects are shown as JSON,
 *  a missing value is a dash, never a 0 that was not returned. */
export function fmtCell(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return '-';
    return Number.isInteger(value) ? value.toLocaleString('en-US') : String(Number(value.toFixed(4)));
  }
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Column names of a result, in the order the first row gives them. */
export function columnsOf(rows: Row[] | undefined | null): string[] {
  const first = rows?.[0];
  return first && typeof first === 'object' ? Object.keys(first) : [];
}

/** "a, b , c" becomes ["a", "b", "c"], at most `max`. */
export function splitList(text: string, max: number): string[] {
  const out: string[] = [];
  for (const part of text.split(',')) {
    const item = part.trim();
    if (item && !out.includes(item)) out.push(item);
  }
  return out.slice(0, max);
}

/** A form value as the scalar the API stores: a number when it reads as one
 *  and `numeric` is set, the text otherwise. */
export function toScalar(text: string, numeric: boolean): Scalar {
  const trimmed = text.trim();
  if (numeric && trimmed !== '' && Number.isFinite(Number(trimmed))) return Number(trimmed);
  return trimmed;
}
