// 「데이터 저장소」 (/ops/stores). A static route, so it wins over
// `/ops/[area]`. The view reads GET /api/ops/stores.

import { StoresView } from '@/components/ops/StoresView';
import { PageHeader } from '@/components/PageHeader';

export default function OpsStoresPage() {
  return (
    <>
      <PageHeader
        title="데이터 저장소"
        meta="Neptune 그래프, OpenSearch Serverless 검색 인덱스, 문서 저장소에 지금 들어 있는 것"
      />
      <div className="mx-auto w-full max-w-[1500px] px-6 py-6 flex flex-col gap-5">
        <StoresView />
      </div>
    </>
  );
}
