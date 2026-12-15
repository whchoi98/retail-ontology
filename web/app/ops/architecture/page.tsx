'use client';

// Operations console: the deployed architecture and how a request moves through
// it. A static route, so it wins over `ops/[area]`. The map is data
// (lib/architecture-flow.json); the view only draws it.

import { ArchitectureFlow } from '@/components/ops/ArchitectureFlow';
import { PageHeader } from '@/components/PageHeader';
import { EDGES, FLOWS, NODES } from '@/lib/architecture-flow';

export default function ArchitecturePage() {
  return (
    <>
      <PageHeader
        title="아키텍처와 동작 방식"
        meta={`구성 요소 ${NODES.length}개, 연결 ${EDGES.length}개, 흐름 ${FLOWS.length}개. 자원 상태는 /api/ops/resources에서 읽습니다`}
      />

      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <ArchitectureFlow />
      </div>
    </>
  );
}
