'use client';

import { RotateCcwIcon } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorState } from '@/components/common/query-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useDeletedProjects, useRestoreProject } from '@/lib/api/projects';
import { formatDate, hostOf } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';

/** Projects an admin can bring back until they are erased for good (P13-10). */
export function DeletedProjects() {
  const { can } = useActiveOrg();
  const deleted = useDeletedProjects(can('ADMIN'));
  const restore = useRestoreProject();

  if (deleted.isError) {
    return <ErrorState error={deleted.error} onRetry={() => void deleted.refetch()} />;
  }
  if (!deleted.data || deleted.data.length === 0) {
    return null;
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recently deleted</CardTitle>
        <CardDescription>
          Restore a project with its history before the day it is erased for good.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {deleted.data.map((project) => (
            <li
              key={project.id}
              className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{project.name}</p>
                <p className="text-xs text-muted-foreground">
                  {hostOf(project.websiteUrl)} · erased on {formatDate(project.erasedAfter)}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                aria-label={`Restore ${project.name}`}
                disabled={restore.isPending}
                onClick={() =>
                  restore.mutate(project.id, {
                    onSuccess: () => toast.success(`${project.name} is back`),
                    onError: (error) => toast.error(errorMessage(error)),
                  })
                }
              >
                <RotateCcwIcon data-icon="inline-start" />
                Restore
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
