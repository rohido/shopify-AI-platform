'use client';

import type { ModuleCardDto, RunResultsDto } from '@qa/core';
import { ArrowRightIcon } from 'lucide-react';
import Link from 'next/link';
import { ModuleStateBadge, ScoreValue } from '@/components/issues/issue-badges';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { MODULE_INFO, MODULE_ORDER } from '@/lib/modules';

/** Modules with a dashboard page in this phase. */
const DASHBOARDS = new Set(['SEO', 'SECURITY', 'CONTENT', 'UI', 'UX']);

function ModuleCard({ card, runId }: { card: ModuleCardDto; runId: string }) {
  const summary = card.summary;
  const body = (
    <Card size="sm" className="h-full transition-colors hover:bg-muted/40">
      <CardHeader>
        <CardDescription className="flex items-center justify-between gap-2">
          <span className="font-medium text-foreground">{MODULE_INFO[card.module].label}</span>
          {card.state === 'SCORED' ? null : <ModuleStateBadge state={card.state} />}
        </CardDescription>
        {summary ? (
          <p className="text-3xl leading-none">
            <ScoreValue score={summary.score} />
            <span className="text-sm text-muted-foreground"> /100</span>
          </p>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-1 text-xs text-muted-foreground">
        {summary ? (
          <>
            <p className="tabular-nums">
              {summary.failedChecks} of {summary.totalChecks} checks failing
            </p>
            <p className="tabular-nums">
              <span
                className={
                  summary.findingsBySeverity.CRITICAL > 0 ? 'font-medium text-destructive' : ''
                }
              >
                {summary.findingsBySeverity.CRITICAL} critical
              </span>
              {' · '}
              {summary.findingsBySeverity.HIGH} high
            </p>
          </>
        ) : (
          <p>
            {card.message ??
              (card.state === 'NOT_RUN'
                ? 'Not selected for this audit'
                : MODULE_INFO[card.module].phase)}
          </p>
        )}
      </CardContent>
    </Card>
  );
  return card.state === 'SCORED' && DASHBOARDS.has(card.module) ? (
    <Link
      href={`/audits/${runId}/${card.module.toLowerCase()}`}
      className="block rounded-xl focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
    >
      {body}
    </Link>
  ) : (
    body
  );
}

/** Overall score, per-module cards and issue counts for one audit run. */
export function RunHealth({ results }: { results: RunResultsDto }) {
  const { issues } = results;
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader>
            <CardDescription>Overall health</CardDescription>
            <CardTitle className="text-4xl">
              <ScoreValue score={results.overallScore} />
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            Mean of the modules that ran
          </CardContent>
        </Card>
        <Card className="sm:col-span-1 lg:col-span-3">
          <CardHeader>
            <CardDescription>Issues in this audit</CardDescription>
            <div className="flex flex-wrap items-end gap-x-8 gap-y-2">
              {[
                { label: 'Detected', value: issues.detected },
                { label: 'New', value: issues.new },
                { label: 'Verified fixed', value: issues.resolved },
                { label: 'Critical', value: issues.bySeverity.CRITICAL },
                { label: 'High', value: issues.bySeverity.HIGH },
              ].map((stat) => (
                <div key={stat.label}>
                  <div className="font-heading text-2xl font-semibold tabular-nums">
                    {stat.value}
                  </div>
                  <div className="text-xs text-muted-foreground">{stat.label}</div>
                </div>
              ))}
            </div>
          </CardHeader>
          <CardContent>
            <Link
              href={`/issues?testRunId=${results.testRunId}&status=all`}
              className="inline-flex items-center gap-1 text-sm font-medium underline-offset-4 hover:underline"
            >
              Review issues
              <ArrowRightIcon className="size-3.5" />
            </Link>
          </CardContent>
        </Card>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        {MODULE_ORDER.flatMap((module) => {
          const card = results.modules.find((candidate) => candidate.module === module);
          return card ? [<ModuleCard key={module} card={card} runId={results.testRunId} />] : [];
        })}
      </div>
    </div>
  );
}
