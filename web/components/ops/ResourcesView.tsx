'use client';

// 「인프라 자원 상태」: what the demo runs on, as each service describes itself
// right now (GET /api/ops/resources). Every group is read on its own. A group
// that was not read shows the reason; a figure that was not read is a dash.
// Nothing here is inferred: no "healthy", no uptime, only the states and
// numbers the describe calls returned.

import { useEffect } from 'react';

import { KpiStrip } from '@/components/KpiStrip';
import { fmtInt } from '@/lib/format';
import {
  opsResources,
  type AiStatus,
  type AuthStatus,
  type ClusterStatus,
  type ComputeStatus,
  type EdgeStatus,
  type InfraStatus,
  type SearchStatus,
} from '@/lib/ops-client';

import {
  Facts, LoadError, Loading, Mono, Panel, ReadBar, ReasonNotice, Section, StateBadge,
  fmtLocal, fmtOnOff, reasonText, useLoader,
} from './OpsParts';

// The state each resource rests in when nothing is changing.
const ECS_STEADY = ['ACTIVE'] as const;
const ROLLOUT_STEADY = ['COMPLETED'] as const;
const CLUSTER_STEADY = ['available'] as const;
const COLLECTION_STEADY = ['ACTIVE'] as const;
const DISTRIBUTION_STEADY = ['Deployed'] as const;

/** A capacity as the service reports it: 1.59, 0.5, 8. */
function fmtCapacity(n: number | null | undefined): string {
  return n == null || Number.isNaN(n) ? '-' : String(Number(n.toFixed(2)));
}

function capacityRange(c: ClusterStatus): string {
  if (c.min_capacity == null || c.max_capacity == null) return '-';
  return `${fmtCapacity(c.min_capacity)} ~ ${fmtCapacity(c.max_capacity)} ${c.capacity_unit}`;
}

/** The current capacity of a cluster and, when there is none, why. */
function capacityNow(c: ClusterStatus): { value: string; note?: string } {
  if (c.error) return { value: '-', note: reasonText(c.error) };
  if (c.current_capacity != null) {
    return { value: `${fmtCapacity(c.current_capacity)} ${c.capacity_unit}`, note: `범위 ${capacityRange(c)}` };
  }
  // The cluster answered. Either the metric did not, or it has no datapoint
  // in the 15 minutes the API asks for.
  return { value: '-', note: reasonText(c.current_capacity_error) ?? '최근 15분 측정값이 없습니다' };
}

export function ResourcesView() {
  const { data, loading, error, load } = useLoader(opsResources);
  useEffect(() => { load(); }, [load]);

  return (
    <>
      <ReadBar onRefresh={load} loading={loading} checkedAt={data?.checked_at} ttl={data?.cache_ttl_s} />

      {error && <LoadError what="인프라 자원 상태를" error={error} onRetry={load} />}
      {!data && loading && <Loading />}

      {data && (
        <>
          <Summary data={data} />

          <Section title="컴퓨팅" meta={data.compute.cluster ? `ECS Fargate, 클러스터 ${data.compute.cluster}` : 'ECS Fargate'}>
            <ComputeTable compute={data.compute} />
          </Section>

          <Section title="데이터" meta="Neptune, Aurora PostgreSQL, OpenSearch Serverless">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
              <ClusterPanel title="그래프 데이터베이스" what="Neptune 클러스터를" cluster={data.graph} />
              <ClusterPanel title="문서 저장소" what="Aurora 클러스터를" cluster={data.documents} />
              <SearchPanel search={data.search} />
            </div>
          </Section>

          <Section title="엣지와 인증" meta="CloudFront, Cognito">
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              <EdgePanel edge={data.edge} />
              <AuthPanel auth={data.auth} />
            </div>
          </Section>

          <Section title="AI 설정" meta="API 태스크의 설정 값이며 조회한 상태가 아닙니다">
            <AiPanel ai={data.ai} />
          </Section>
        </>
      )}
    </>
  );
}

// ─── Summary ────────────────────────────────────────────────────────────────

function Summary({ data }: { data: InfraStatus }) {
  const { compute, graph, documents, search } = data;
  const sum = (pick: (s: ComputeStatus['services'][number]) => number | null | undefined) => {
    const values = compute.services.map(pick);
    // One service without the figure and the total would be a guess.
    return values.length > 0 && values.every((v) => v != null)
      ? values.reduce<number>((total, v) => total + (v ?? 0), 0)
      : null;
  };
  const running = sum((s) => s.running);
  const desired = sum((s) => s.desired);
  const neptune = capacityNow(graph);
  const aurora = capacityNow(documents);

  return (
    <KpiStrip kpis={[
      {
        label: 'ECS 실행 태스크',
        value: fmtInt(running),
        delta: compute.error ? reasonText(compute.error) : desired != null ? `목표 ${fmtInt(desired)}개` : undefined,
      },
      { label: 'Neptune 현재 용량', value: neptune.value, delta: neptune.note },
      { label: 'Aurora 현재 용량', value: aurora.value, delta: aurora.note },
      {
        label: '검색 인덱스 문서',
        value: fmtInt(search.doc_count),
        delta: reasonText(search.doc_count_error) ?? search.index ?? undefined,
      },
    ]} />
  );
}

// ─── Compute ────────────────────────────────────────────────────────────────

function ComputeTable({ compute }: { compute: ComputeStatus }) {
  if (compute.error) return <ReasonNotice what="ECS 서비스를" reason={compute.error} />;
  if (compute.services.length === 0) return <p className="notice">ECS 서비스가 없습니다</p>;
  return (
    <div className="card overflow-x-auto">
      <table className="table">
        <thead>
          <tr>
            <th>서비스</th>
            <th>상태</th>
            <th className="num">실행 중</th>
            <th className="num">목표</th>
            <th className="num">대기</th>
            <th>배포</th>
            <th>태스크 정의</th>
            <th>배포 시각</th>
          </tr>
        </thead>
        <tbody>
          {compute.services.map((s) => (
            <tr key={s.name}>
              <td><Mono>{s.name}</Mono></td>
              <td><StateBadge state={s.status} steady={ECS_STEADY} /></td>
              <td className="num">{fmtInt(s.running)}</td>
              <td className="num">{fmtInt(s.desired)}</td>
              <td className="num">{fmtInt(s.pending)}</td>
              <td><StateBadge state={s.rollout_state} steady={ROLLOUT_STEADY} /></td>
              <td>{s.task_definition ? <Mono>{s.task_definition}</Mono> : '-'}</td>
              <td className="font-mono text-2xs text-ink-400 whitespace-nowrap">{fmtLocal(s.deployed_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ─── Data ───────────────────────────────────────────────────────────────────

function ClusterPanel({ title, what, cluster }: { title: string; what: string; cluster: ClusterStatus }) {
  const now = capacityNow(cluster);
  return (
    <Panel
      title={title}
      sub={cluster.identifier}
      state={!cluster.error && <StateBadge state={cluster.status} steady={CLUSTER_STEADY} />}
    >
      {cluster.error ? (
        <div className="p-3"><ReasonNotice what={what} reason={cluster.error} /></div>
      ) : (
        <Facts rows={[
          {
            label: '엔진',
            value: cluster.engine ? <Mono>{[cluster.engine, cluster.engine_version].filter(Boolean).join(' ')}</Mono> : '-',
          },
          { label: '용량 범위', value: capacityRange(cluster) },
          {
            label: '현재 용량',
            value: cluster.current_capacity != null
              ? now.value
              : <span className="text-ink-400">{now.note}</span>,
          },
          { label: 'IAM 인증', value: fmtOnOff(cluster.iam_auth) },
          { label: '저장 암호화', value: fmtOnOff(cluster.encrypted) },
        ]} />
      )}
    </Panel>
  );
}

function SearchPanel({ search }: { search: SearchStatus }) {
  return (
    <Panel
      title="검색"
      sub={search.collection}
      state={!search.error && <StateBadge state={search.status} steady={COLLECTION_STEADY} />}
    >
      {/* The collection and the index are two reads: one can answer without the other. */}
      {search.error && (
        <div className="px-3 pt-3"><ReasonNotice what="OpenSearch Serverless 컬렉션을" reason={search.error} /></div>
      )}
      <Facts rows={[
        ...(search.error ? [] : [
          { label: '유형', value: search.type ? <Mono>{search.type}</Mono> : '-' },
          { label: '대기 복제본', value: search.standby_replicas ? <Mono>{search.standby_replicas}</Mono> : '-' },
        ]),
        { label: '인덱스', value: search.index ? <Mono>{search.index}</Mono> : '-' },
        {
          label: '문서 수',
          value: search.doc_count_error
            ? <span className="text-ink-400">{reasonText(search.doc_count_error)}</span>
            : fmtInt(search.doc_count),
        },
      ]} />
    </Panel>
  );
}

// ─── Edge and auth ──────────────────────────────────────────────────────────

function EdgePanel({ edge }: { edge: EdgeStatus }) {
  return (
    <Panel
      title="CloudFront 배포"
      sub={edge.domain_name}
      state={!edge.error && <StateBadge state={edge.status} steady={DISTRIBUTION_STEADY} />}
    >
      {edge.error ? (
        <div className="p-3"><ReasonNotice what="CloudFront 배포를" reason={edge.error} /></div>
      ) : (
        <Facts rows={[
          { label: '사용 여부', value: fmtOnOff(edge.enabled) },
          {
            label: '대체 도메인',
            value: edge.aliases.length > 0
              ? <span className="flex flex-wrap gap-x-3 gap-y-1">{edge.aliases.map((a) => <Mono key={a}>{a}</Mono>)}</span>
              : '없음',
          },
          { label: '요금 등급', value: edge.price_class ? <Mono>{edge.price_class}</Mono> : '-' },
          { label: 'HTTP 버전', value: edge.http_version ? <Mono>{edge.http_version}</Mono> : '-' },
        ]} />
      )}
    </Panel>
  );
}

function AuthPanel({ auth }: { auth: AuthStatus }) {
  return (
    <Panel title="Cognito 사용자 풀" sub={auth.pool_name}>
      {auth.error ? (
        <div className="p-3"><ReasonNotice what="Cognito 사용자 풀을" reason={auth.error} /></div>
      ) : (
        <Facts rows={[
          { label: '풀 ID', value: auth.pool_id ? <Mono>{auth.pool_id}</Mono> : '-' },
          // Cognito's own estimate, not a count of sign-ins.
          { label: '사용자 수 (Cognito 추정)', value: fmtInt(auth.estimated_users) },
          { label: 'MFA', value: auth.mfa ? <Mono>{auth.mfa}</Mono> : '-' },
        ]} />
      )}
    </Panel>
  );
}

// ─── AI ─────────────────────────────────────────────────────────────────────

function AiPanel({ ai }: { ai: AiStatus }) {
  const id = (value: string | null | undefined) => (value ? <Mono>{value}</Mono> : '설정 안 됨');
  return (
    <div className="card">
      <Facts rows={[
        { label: '대화와 인사이트 모델', value: id(ai.chat_model) },
        { label: '경량 모델 (지식 베이스 답변)', value: id(ai.lite_model) },
        { label: '임베딩 모델', value: id(ai.embed_model) },
        // The configured profile; this page does not ask Bedrock whether it exists in the region.
        { label: '리랭커', value: id(ai.rerank_model) },
        {
          label: '가드레일',
          value: ai.guardrail_id
            ? <span className="flex flex-wrap items-center gap-2"><Mono>{ai.guardrail_id}</Mono>{ai.guardrail_version && <span className="tag">버전 {ai.guardrail_version}</span>}</span>
            : '설정 안 됨',
        },
        { label: '지식 베이스', value: id(ai.kb_id) },
        { label: 'AgentCore 메모리', value: id(ai.memory_id) },
      ]} />
    </div>
  );
}
