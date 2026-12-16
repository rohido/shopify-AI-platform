import type { ProjectDto } from '@qa/core';
import { GlobeIcon } from 'lucide-react';
import Link from 'next/link';
import { RunStatusBadge } from '@/components/audits/run-status-badge';
import { ScoreValue } from '@/components/issues/issue-badges';
import { Badge } from '@/components/ui/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { formatRelative, hostOf } from '@/lib/format';

export function ProjectCard({ project }: { project: ProjectDto }) {
  const score = project.lastRun?.overallScore ?? null;
  return (
    <Card className="relative transition-shadow hover:ring-foreground/20">
      <CardHeader>
        <CardTitle className="truncate">
          <Link href={`/projects/${project.id}`} className="after:absolute after:inset-0">
            {project.name}
          </Link>
        </CardTitle>
        <CardDescription className="flex items-center gap-1.5 truncate">
          <GlobeIcon className="size-3.5 shrink-0" />
          {hostOf(project.websiteUrl)}
        </CardDescription>
        {score === null ? null : (
          <CardAction className="text-right">
            <ScoreValue score={score} className="text-2xl leading-none" />
            <p className="text-xs text-muted-foreground">Health</p>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2">
        <Badge variant="secondary">{project.platform.toLowerCase()}</Badge>
        <Badge variant="outline">{project.environment.toLowerCase()}</Badge>
        <span className="ml-auto text-xs text-muted-foreground">
          {project.lastRun ? (
            <span className="flex items-center gap-2">
              <RunStatusBadge status={project.lastRun.status} />
              {formatRelative(project.lastRun.createdAt)}
            </span>
          ) : (
            'Not audited yet'
          )}
        </span>
      </CardContent>
    </Card>
  );
}
