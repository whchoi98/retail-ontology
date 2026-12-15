// Shown on the pages that save definitions (/cq, /metrics) when the API answered
// from its in-process store: a save there is not a save. The API moves to the
// database as soon as it answers (probed every minute) and starts from what is
// stored there, so a reconnect discards these changes just as a restart does.

import type { StoreBackend } from '@/lib/ops-client';

export function StoreNotice({ store }: { store: StoreBackend | null | undefined }) {
  if (store !== 'memory') return null;
  return (
    <div role="status" className="notice notice-warn">
      데이터베이스에 연결되지 않아 메모리 저장소로 동작합니다. 여기서 저장한 내용은 데이터베이스에 다시
      연결되거나 API를 재시작하면 사라지고 다른 API 작업(task)과 공유되지 않습니다.
    </div>
  );
}
