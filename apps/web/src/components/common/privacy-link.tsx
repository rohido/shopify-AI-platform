'use client';

import Link from 'next/link';
import { usePrivacy } from '@/lib/api/privacy';

/** Only where a policy is published. */
export function PrivacyLink() {
  const { data } = usePrivacy();
  return data ? (
    <Link
      href="/privacy"
      className="text-xs text-muted-foreground underline-offset-4 hover:underline"
    >
      Privacy policy
    </Link>
  ) : null;
}
