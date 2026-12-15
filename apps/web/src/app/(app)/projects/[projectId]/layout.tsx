'use client';

import { isTerminalRunStatus } from '@qa/core';
import { ExternalLinkIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { StartAuditDialog } from '@/components/audits/start-audit-dialog';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { SectionTabs } from '@/components/common/section-tabs';
import { Badge } from '@/components/ui/badge';
import { useProject } from '@/lib/api/projects';
import { hostOf } from '@/lib/format';
import { useActiveOrg } from '@/lib/org-context';

export default function ProjectLayout({ children }: { children: React.ReactNode }) {
  const { projectId } = useParams<{ projectId: string }>();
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
              disabled={auditRunning || project.data.status !== 'ACTIVE'}
            />
          ) : null
        }
      />
      <SectionTabs label="Project sections" tabs={tabs} />
      {children}
    </>
  );
}
