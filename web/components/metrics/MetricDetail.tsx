'use client';

// One stored metric, read-only: what it means, what it takes, the query it
// runs and how that query lines up with the ontology. Editing and deleting
// start here.

import { useState } from 'react';
import { Pencil, Trash2 } from 'lucide-react';

import { OntologyCheck } from '@/components/OntologyCheck';
import {
  deleteMetric, failureOf, fmtTime,
  type Failure, type Metric,
} from '@/lib/definitions-client';
import { useLatestRequest } from '@/lib/use-latest-request';
import { PARAM_TYPE_KO, scalarText } from './metric-draft';

interface Props {
  metric: Metric;
  onEdit: () => void;
  onDeleted: (id: string) => void;
}

export function MetricDetail({ metric, onEdit, onDeleted }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const begin = useLatestRequest();

  async function remove() {
    const isLatest = begin();
    setDeleting(true);
    setFailure(null);
    try {
      await deleteMetric(metric.id);
      if (isLatest()) onDeleted(metric.id);
    } catch (e) {
      if (isLatest()) {
        setFailure(failureOf(e));
        setDeleting(false);
      }
    }
  }

  return (
    <section className="card space-y-4 p-4" aria-label="지표 정의">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium text-ink-100">{metric.name}</h2>
        <span className="sku-tag">{metric.id}</span>
        {metric.unit && <span className="tag">단위 {metric.unit}</span>}
        {metric.builtin && <span className="tag">기본 제공</span>}
        <span className="font-mono text-2xs text-ink-500">
          v{metric.version}, {fmtTime(metric.updated_at)} UTC 저장
        </span>
        <div className="flex-1" />
        <button type="button" className="btn btn-sm btn-secondary" onClick={onEdit}>
          <Pencil strokeWidth={1.5} aria-hidden /> 수정
        </button>
      </div>

      {metric.description && <p className="max-w-3xl text-sm leading-6 text-ink-400">{metric.description}</p>}

      {metric.keywords.length > 0 && (
        <div className="flex items-start gap-3">
          <div className="w-24 shrink-0 pt-0.5 text-xs text-ink-500">검색어</div>
          <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
            {metric.keywords.map((k) => <span key={k} className="tag">{k}</span>)}
          </div>
        </div>
      )}

      <div>
        <div className="label mb-2">매개변수 {metric.params.length}개</div>
        {metric.params.length === 0 ? (
          <p className="text-xs text-ink-500">매개변수 없이 실행하는 지표입니다</p>
        ) : (
          <div className="overflow-x-auto rounded-md border border-ink-700">
            <table className="table" aria-label="매개변수">
              <thead>
                <tr>
                  <th scope="col">이름</th>
                  <th scope="col">형식</th>
                  <th scope="col">필수</th>
                  <th scope="col">기본값</th>
                  <th scope="col">예시</th>
                  <th scope="col">설명</th>
                </tr>
              </thead>
              <tbody>
                {metric.params.map((p) => (
                  <tr key={p.name}>
                    <td className="font-mono">${p.name}</td>
                    <td>{PARAM_TYPE_KO[p.type]}</td>
                    <td>{p.required ? '필수' : '선택'}</td>
                    <td className="font-mono">{scalarText(p.default) || '-'}</td>
                    <td className="font-mono">{scalarText(p.example) || '-'}</td>
                    <td className="text-ink-400">{p.description || '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <div className="label mb-2">Cypher</div>
        <pre className="max-h-72 overflow-auto whitespace-pre rounded-md border border-ink-700 bg-ink-975 p-3 font-mono text-xs leading-5 text-ink-100">
          {metric.cypher}
        </pre>
      </div>

      <OntologyCheck check={metric.check} />

      {failure && (
        <div role="alert" className="notice notice-bad flex items-center gap-3">
          <span className="min-w-0 flex-1 break-words">지표를 삭제하지 못했습니다. {failure.message}</span>
          <button type="button" onClick={remove} className="btn btn-sm btn-secondary shrink-0">다시 시도</button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-ink-700 pt-3">
        {/* The API refuses to delete a seeded metric: the seed is written once and shared. */}
        {metric.builtin ? (
          <span className="text-xs text-ink-500">기본 제공 지표는 수정할 수 있고 삭제할 수 없습니다</span>
        ) : confirming ? (
          <>
            <span className="text-xs text-ink-400">이 정의를 삭제합니다. 되돌릴 수 없습니다</span>
            <button key="confirm" type="button" className="btn btn-sm btn-danger" disabled={deleting} onClick={remove}>
              {deleting ? '삭제 중' : '삭제 확인'}
            </button>
            <button type="button" className="btn btn-sm btn-ghost" disabled={deleting} onClick={() => setConfirming(false)}>
              취소
            </button>
          </>
        ) : (
          <button key="ask" type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirming(true)}>
            <Trash2 strokeWidth={1.5} aria-hidden /> 삭제
          </button>
        )}
      </div>
    </section>
  );
}
