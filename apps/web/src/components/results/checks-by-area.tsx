'use client';

import type { RuleExecutionDto } from '@qa/core';
import {
  CheckCircle2Icon,
  CircleDashedIcon,
  CircleXIcon,
  InfoIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import Link from 'next/link';
import { SeverityBadge } from '@/components/issues/issue-badges';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { areaLabel } from '@/lib/issues';

function CheckIcon({ check }: { check: RuleExecutionDto }) {
  if (check.status === 'ERRORED') {
    return <TriangleAlertIcon className="size-4 shrink-0 text-amber-600" aria-label="Errored" />;
  }
  if (check.status === 'NOT_APPLICABLE') {
    return (
      <CircleDashedIcon
        className="size-4 shrink-0 text-muted-foreground"
        aria-label="Not applicable"
      />
    );
  }
  if (check.failed > 0) {
    return <CircleXIcon className="size-4 shrink-0 text-destructive" aria-label="Failing" />;
  }
  return check.findings > 0 ? (
    <InfoIcon className="size-4 shrink-0 text-sky-600" aria-label="Informational" />
  ) : (
    <CheckCircle2Icon className="size-4 shrink-0 text-emerald-600" aria-label="Passing" />
  );
}

function checkNote(check: RuleExecutionDto): string {
  if (check.status === 'ERRORED') {
    return `Could not run: ${check.error ?? 'unknown error'}`;
  }
  if (check.status === 'NOT_APPLICABLE') {
    return 'Nothing to check on this site';
  }
  if (check.failed > 0) {
    return `${check.failed} of ${check.applicable} failing`;
  }
  return check.findings > 0
    ? `${check.findings} informational note(s) — no action needed`
    : `${check.applicable} checked, all passing`;
}

/** Every check of a module grouped by area (titles, canonical, headers…) with pass/fail counts. */
export function ChecksByArea({
  runId,
  checks,
}: {
  runId: string;
  checks: readonly RuleExecutionDto[];
}) {
  const areas = new Map<string, RuleExecutionDto[]>();
  for (const check of checks) {
    areas.set(check.area, [...(areas.get(check.area) ?? []), check]);
  }
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {[...areas].map(([area, list]) => {
        const failing = list.filter((check) => check.failed > 0).length;
        const executed = list.filter((check) => check.status === 'EXECUTED').length;
        return (
          <Card key={area} size="sm">
            <CardHeader>
              <CardTitle>{areaLabel(area)}</CardTitle>
              <CardDescription>
                {failing > 0 ? `${failing} failing` : 'All passing'} · {executed} of {list.length}{' '}
                checks ran
              </CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="divide-y">
                {list.map((check) => (
                  <li key={check.ruleId} className="flex items-start gap-2 py-2">
                    <CheckIcon check={check} />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        {check.findings > 0 ? (
                          <Link
                            href={`/issues?testRunId=${runId}&ruleId=${encodeURIComponent(check.ruleId)}&status=all`}
                            className="text-sm font-medium underline-offset-4 hover:underline"
                          >
                            {check.title}
                          </Link>
                        ) : (
                          <span className="text-sm font-medium">{check.title}</span>
                        )}
                        {check.failed > 0 ? <SeverityBadge severity={check.severity} /> : null}
                      </div>
                      <p className="text-xs text-muted-foreground">{checkNote(check)}</p>
                    </div>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}
