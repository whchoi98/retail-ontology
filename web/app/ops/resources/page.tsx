// 「인프라 자원 상태」 (/ops/resources). A static route, so it wins over
// `/ops/[area]`. The view reads GET /api/ops/resources.

import { ResourcesView } from '@/components/ops/ResourcesView';
import { PageHeader } from '@/components/PageHeader';

export default function OpsResourcesPage() {
  return (
    <>
      <PageHeader
        title="인프라 자원 상태"
        meta="ECS, Neptune, Aurora, OpenSearch Serverless, CloudFront, Cognito가 지금 보고하는 상태, 자원마다 조회 한 번"
      />
      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <ResourcesView />
      </div>
    </>
  );
}
