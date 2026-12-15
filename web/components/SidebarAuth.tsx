'use client';

// Sidebar footer auth widget — fetches /api/auth/whoami to determine if a
// user is logged in and shows their email plus a logout button. Used by
// Sidebar.tsx in the bottom slot. Self-contained so the parent component
// doesn't need to thread auth state through props.

import { useEffect, useState } from 'react';
import { LogIn, LogOut, User as UserIcon } from 'lucide-react';

type Whoami =
  | { authenticated: true; email?: string; sub?: string; username?: string }
  | { authenticated: false };

// Same variable as lib/api-client.ts. It already ends in the origin (or is
// empty for same-origin), so the `/api` prefix is written out below.
const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? '';

export function SidebarAuth() {
  const [me, setMe] = useState<Whoami | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch(`${API_BASE}/api/auth/whoami`, { credentials: 'include' })
      .then(async (r) => {
        // 401 returns JSON `{authenticated: false}` — still parse it.
        const body = await r.json().catch(() => ({ authenticated: false }));
        if (!cancelled) setMe(body as Whoami);
      })
      .catch(() => { if (!cancelled) setMe({ authenticated: false }); });
    return () => { cancelled = true; };
  }, []);

  if (!me) {
    return (
      <div className="border-t border-ink-700 px-5 py-3 text-xs text-ink-500">
        세션 확인 중
      </div>
    );
  }

  if (!me.authenticated) {
    return (
      <div className="border-t border-ink-700 p-3">
        <a href={`${API_BASE}/api/auth/login`} className="btn btn-primary btn-sm w-full">
          <LogIn strokeWidth={1.5} />
          로그인
        </a>
      </div>
    );
  }

  const label = me.email || me.username || me.sub || 'authenticated';
  return (
    <div className="border-t border-ink-700 p-3 space-y-2">
      <div className="flex items-center gap-2 px-2 min-w-0">
        <UserIcon className="w-4 h-4 shrink-0 text-ink-500" strokeWidth={1.5} />
        <div className="min-w-0 flex-1">
          <div className="text-2xs text-ink-500 leading-4">로그인됨</div>
          <div className="text-xs text-ink-100 truncate" title={label}>{label}</div>
        </div>
      </div>
      <a href={`${API_BASE}/api/auth/logout`} className="btn btn-secondary btn-sm w-full">
        <LogOut strokeWidth={1.5} />
        로그아웃
      </a>
    </div>
  );
}
