'use client';

import { ArrowLeftIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { AppSidebar } from '@/components/app-shell/app-sidebar';
import { NoWorkspace } from '@/components/app-shell/no-workspace';
import { ThemeToggle } from '@/components/app-shell/theme-toggle';
import { ErrorState, FullPageSpinner } from '@/components/common/query-state';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { useMe } from '@/lib/api/auth';
import { isApiError } from '@/lib/api/client';
import { APP_NAME } from '@/lib/brand';
import { OrgProvider } from '@/lib/org-context';

/** Authenticated area: resolves the session, provides the active organization and the app shell. */
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const me = useMe();
  const unauthenticated = isApiError(me.error, 401);

  useEffect(() => {
    if (unauthenticated) {
      router.replace(`/login?next=${encodeURIComponent(pathname)}`);
    }
  }, [unauthenticated, pathname, router]);

  if (me.isPending || unauthenticated) {
    return <FullPageSpinner />;
  }
  if (me.isError) {
    return (
      <div className="mx-auto max-w-lg p-6">
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
      </div>
    );
  }

  if (me.data.organizations.length === 0) {
    // Without a workspace there is only one's own account.
    return pathname === '/account' ? (
      <main className="mx-auto w-full max-w-3xl space-y-6 p-4 md:p-6">
        <Button variant="ghost" size="sm" render={<Link href="/dashboard" />} nativeButton={false}>
          <ArrowLeftIcon data-icon="inline-start" />
          Back
        </Button>
        {children}
      </main>
    ) : (
      <NoWorkspace />
    );
  }

  return (
    <OrgProvider organizations={me.data.organizations} retention={me.data.retention}>
      <SidebarProvider>
        <AppSidebar user={me.data.user} operator={me.data.operator} />
        {/* A flex item grows to its widest content (wide tables) unless allowed to shrink. */}
        <SidebarInset className="min-w-0">
          <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-4 backdrop-blur">
            <SidebarTrigger className="-ml-1" />
            <Separator orientation="vertical" className="mr-2 h-4 self-center!" />
            <span className="text-sm font-medium text-muted-foreground">{APP_NAME}</span>
            <div className="ml-auto">
              <ThemeToggle />
            </div>
          </header>
          {/* `SidebarInset` is the page's `main` already; a page has one. */}
          <div className="mx-auto w-full max-w-6xl flex-1 space-y-6 p-4 md:p-6">{children}</div>
        </SidebarInset>
      </SidebarProvider>
    </OrgProvider>
  );
}
