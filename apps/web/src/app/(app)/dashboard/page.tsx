'use client';

import { isTerminalRunStatus } from '@qa/core';
import { ActivityIcon, FolderKanbanIcon, ShieldCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { RunsTable } from '@/components/audits/runs-table';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { CreateProjectDialog } from '@/components/projects/create-project-dialog';
import { ProjectCard } from '@/components/projects/project-card';
import { Button } from '@/components/ui/button';
import { Card, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { useMe } from '@/lib/api/auth';
import { useProjects } from '@/lib/api/projects';
import { useActiveOrg } from '@/lib/org-context';

function StatCard({ label, value, hint }: { label: string; value: React.ReactNode; hint: string }) {
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="font-normal text-muted-foreground">{label}</CardTitle>
        <p className="font-heading text-3xl font-semibold tabular-nums">{value}</p>
        <CardDescription className="text-xs">{hint}</CardDescription>
      </CardHeader>
    </Card>
  );
}

export default function DashboardPage() {
  const { organization, can } = useActiveOrg();
  const me = useMe();
  const projects = useProjects();
  const firstName = me.data?.user.name.split(/\s+/)[0] ?? '';
  const list = projects.data ?? [];
  const active = list.filter((p) => p.lastRun && !isTerminalRunStatus(p.lastRun.status)).length;
  const audited = list.filter((p) => p.lastRun).length;

  return (
    <>
      <PageHeader
        title={firstName ? `Welcome, ${firstName}` : 'Dashboard'}
        description={`Store health across ${organization.name}.`}
        actions={can('MEMBER') ? <CreateProjectDialog /> : null}
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <StatCard
          label="Projects"
          value={projects.isPending ? '—' : list.length}
          hint="Stores in this organization"
        />
        <StatCard
          label="Audits running"
          value={projects.isPending ? '—' : active}
          hint="Live right now"
        />
        <StatCard
          label="Audited stores"
          value={projects.isPending ? '—' : audited}
          hint="With at least one audit"
        />
      </div>

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-heading text-lg font-semibold">Projects</h2>
          {list.length > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              nativeButton={false}
              render={<Link href="/projects" />}
            >
              View all
            </Button>
          ) : null}
        </div>
        {projects.isPending ? (
          <LoadingRows rows={2} />
        ) : projects.isError ? (
          <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
        ) : list.length === 0 ? (
          <Empty className="border border-dashed">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FolderKanbanIcon />
              </EmptyMedia>
              <EmptyTitle>Add your first store</EmptyTitle>
              <EmptyDescription>
                Create a project for a Shopify store, then run an audit across UI, UX, SEO, content
                and security.
              </EmptyDescription>
            </EmptyHeader>
            {can('MEMBER') ? (
              <EmptyContent>
                <CreateProjectDialog />
              </EmptyContent>
            ) : null}
          </Empty>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {list.slice(0, 6).map((project) => (
              <ProjectCard key={project.id} project={project} />
            ))}
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="flex items-center gap-2 font-heading text-lg font-semibold">
          <ActivityIcon className="size-4" />
          Recent audits
        </h2>
        <RunsTable />
      </section>

      <p className="flex items-center gap-2 text-xs text-muted-foreground">
        <ShieldCheckIcon className="size-3.5" />
        Health scores appear once the SEO and Security engines ship (Phase 2).
      </p>
    </>
  );
}
