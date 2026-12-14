'use client';

import { isTerminalRunStatus } from '@qa/core';
import { ExternalLinkIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import { StartAuditDialog } from '@/components/audits/start-audit-dialog';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import { useProject } from '@/lib/api/projects';
import { hostOf } from '@/lib/format';
import { useActiveOrg } from '@/lib/org-context';
import { cn } from '@/lib/utils';

export default function ProjectLayout({ children }: { children: React.ReactNode }) {
  const { projectId } = useParams<{ projectId: string }>();
  const pathname = usePathname();
  const { can } = useActiveOrg();
  const project = useProject(projectId);

  if (project.isPending) {
    return <LoadingRows rows={4} />;
  }
  if (project.isError) {
    return <ErrorState error={project.error} onRetry={() => void project.refetch()} />;
  }

  const base = `/projects/${projectId}`;
  const tabs = [
    { href: base, label: 'Overview' },
    { href: `${base}/audits`, label: 'Audits' },
    { href: `${base}/issues`, label: 'Issues' },
    { href: `${base}/pages`, label: 'Pages' },
    { href: `${base}/store`, label: 'Store' },
    { href: `${base}/design`, label: 'Design' },
    { href: `${base}/rules`, label: 'Rules' },
    { href: `${base}/settings`, label: 'Settings' },
  ];
  const lastRun = project.data.lastRun;
  const auditRunning = lastRun !== null && !isTerminalRunStatus(lastRun.status);

  return (
    <>
      <PageHeader
        title={project.data.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            <a
              href={project.data.websiteUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 underline-offset-4 hover:underline"
            >
              {hostOf(project.data.websiteUrl)}
              <ExternalLinkIcon className="size-3" />
            </a>
            <Badge variant="secondary">{project.data.platform.toLowerCase()}</Badge>
            <Badge variant="outline">{project.data.environment.toLowerCase()}</Badge>
          </span>
        }
        actions={
          can('MEMBER') ? (
            <StartAuditDialog
              projectId={projectId}
              defaults={project.data.configuration}
              verified={project.data.verificationStatus === 'VERIFIED'}
              canAuthorize={can('ADMIN')}
              disabled={auditRunning || project.data.status !== 'ACTIVE'}
            />
          ) : null
        }
      />
      <nav
        className="-mx-4 flex gap-1 overflow-x-auto border-b px-4 [scrollbar-width:none] sm:mx-0 sm:px-0"
        aria-label="Project sections"
      >
        {tabs.map((tab) => {
          const selected = pathname === tab.href;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={selected ? 'page' : undefined}
              className={cn(
                '-mb-px shrink-0 border-b-2 px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors',
                selected
                  ? 'border-primary text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground',
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
      {children}
    </>
  );
}
