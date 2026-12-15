'use client';

import { FolderKanbanIcon } from 'lucide-react';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { CreateProjectDialog } from '@/components/projects/create-project-dialog';
import { DeletedProjects } from '@/components/projects/deleted-projects';
import { ProjectCard } from '@/components/projects/project-card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { useProjects } from '@/lib/api/projects';
import { useActiveOrg } from '@/lib/org-context';

export default function ProjectsPage() {
  const { can } = useActiveOrg();
  const projects = useProjects();

  return (
    <>
      <PageHeader
        title="Projects"
        description="Each project is one store you audit."
        actions={can('MEMBER') ? <CreateProjectDialog /> : null}
      />
      {projects.isPending ? (
        <LoadingRows rows={3} />
      ) : projects.isError ? (
        <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />
      ) : projects.data.length === 0 ? (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderKanbanIcon />
            </EmptyMedia>
            <EmptyTitle>No projects yet</EmptyTitle>
            <EmptyDescription>
              {can('MEMBER')
                ? 'Create a project with your store URL to start auditing.'
                : 'Ask an admin of this workspace to add a store.'}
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
          {projects.data.map((project) => (
            <ProjectCard key={project.id} project={project} />
          ))}
        </div>
      )}
      <DeletedProjects />
    </>
  );
}
