'use client';

import { PlugIcon } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useProjects } from '@/lib/api/projects';
import { hostOf } from '@/lib/format';
import { CONNECTION_MODE_LABELS, CONNECTION_STATUS_META } from '@/lib/store';
import { TONE_CLASSES } from '@/lib/tones';

export default function IntegrationsPage() {
  const projects = useProjects();
  return (
    <>
      <PageHeader
        title="Integrations"
        description="Store connections per project. Read-only Shopify access unlocks catalogue, inventory and content checks."
      />
      {projects.isPending ? (
        <LoadingRows rows={4} />
      ) : projects.isError ? (
        <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
      ) : projects.data.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <PlugIcon />
            </EmptyMedia>
            <EmptyTitle>No projects yet</EmptyTitle>
            <EmptyDescription>
              Create a project, then connect its Shopify store from the project’s Store tab.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="overflow-x-auto rounded-xl ring-1 ring-foreground/10">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Project</TableHead>
                <TableHead>Shopify store</TableHead>
                <TableHead>Connection</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.data.map((project) => (
                <TableRow key={project.id}>
                  <TableCell>
                    <Link
                      href={`/projects/${project.id}/store`}
                      className="font-medium underline-offset-4 hover:underline"
                    >
                      {project.name}
                    </Link>
                    <span className="block text-xs text-muted-foreground">
                      {hostOf(project.websiteUrl)}
                    </span>
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {project.store?.shopDomain ?? '—'}
                  </TableCell>
                  <TableCell>
                    {project.store ? CONNECTION_MODE_LABELS[project.store.mode] : 'Not connected'}
                  </TableCell>
                  <TableCell>
                    {project.store ? (
                      <Badge
                        className={TONE_CLASSES[CONNECTION_STATUS_META[project.store.status].tone]}
                      >
                        {CONNECTION_STATUS_META[project.store.status].label}
                      </Badge>
                    ) : (
                      <Link
                        href={`/projects/${project.id}/store`}
                        className="text-sm underline-offset-4 hover:underline"
                      >
                        Connect
                      </Link>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
