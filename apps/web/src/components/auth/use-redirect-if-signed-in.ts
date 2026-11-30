'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';
import { useMe } from '@/lib/api/auth';

/** Only same-site relative paths are accepted as post-login destinations (no open redirects). */
export function safeNextPath(next: string | null): string {
  return next?.startsWith('/') && !next.startsWith('//') ? next : '/dashboard';
}

export function useNextPath(): string {
  return safeNextPath(useSearchParams().get('next'));
}

/** Sends already-authenticated visitors of /login or /register straight to the app. */
export function useRedirectIfSignedIn(): void {
  const router = useRouter();
  const next = useNextPath();
  const { data } = useMe();
  useEffect(() => {
    if (data) {
      router.replace(next);
    }
  }, [data, next, router]);
}
