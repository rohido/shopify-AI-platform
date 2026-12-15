'use client';

import type { PlanUsageDto } from '@qa/core';
import { GaugeIcon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { useId } from 'react';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { usePlanUsage } from '@/lib/api/plans';
import { MODULE_INFO, MODULE_ORDER } from '@/lib/modules';
import { auditsCovered, planDay, planMonth } from '@/lib/plans';
import { cn } from '@/lib/utils';

const number = (value: number) => value.toLocaleString('en');
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const browserTime = (minutes: number) => `${number(minutes)} min`;

/**
 * One figure of the month, with a bar when the plan sets a limit. The bar's colour only repeats
 * what the note beside the warning sign says.
 */
function Figure({
  label,
  value,
  used,
  limit = null,
  note,
  warning,
}: {
  label: string;
  /** The figure as shown when there is no limit (or instead of the bare number). */
  value?: string;
  used: number;
  limit?: number | null;
  note?: string | undefined;
  /** Why this figure needs attention. */
  warning?: string | undefined;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <p id={id} className="text-sm text-muted-foreground">
        {label}
      </p>
      <p className="text-lg leading-none font-semibold">
        {value ?? number(used)}
        {limit === null ? null : (
          <span className="text-sm font-normal text-muted-foreground"> of {number(limit)}</span>
        )}
      </p>
      {limit === null ? null : (
        <Progress
          value={limit === 0 ? 100 : Math.min(100, (used / limit) * 100)}
          aria-labelledby={id}
          className={cn(
            '[&_[data-slot=progress-track]]:h-1.5 [&_[data-slot=progress-track]]:bg-primary/15',
            warning &&
              '[&_[data-slot=progress-indicator]]:bg-amber-500 [&_[data-slot=progress-track]]:bg-amber-500/20',
          )}
        />
      )}
      {warning ? (
        <p className="flex items-start gap-1 text-xs">
          <TriangleAlertIcon className="mt-px size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          {warning}
        </p>
      ) : note ? (
        <p className="text-xs text-muted-foreground">{note}</p>
      ) : null}
    </div>
  );
}

function Figures({ usage }: { usage: PlanUsageDto }) {
  const { plan } = usage;
  const audits = auditsCovered(plan);
  const people = usage.members + usage.pendingInvitations;
  return (
    <div className="grid gap-x-6 gap-y-5 sm:grid-cols-2 lg:grid-cols-3">
      <Figure
        label="Stores"
        used={usage.stores}
        limit={plan.stores}
        warning={
          plan.stores !== null && usage.stores > plan.stores
            ? 'More than the plan covers: archive some to go on auditing'
            : undefined
        }
      />
      <Figure
        label="People"
        used={people}
        limit={plan.members}
        note={usage.pendingInvitations > 0 ? `${usage.pendingInvitations} invited` : undefined}
      />
      <Figure
        label="Audits this month"
        used={usage.month.audits}
        limit={audits}
        note={
          plan.auditsPerStore === null
            ? undefined
            : `Up to ${number(plan.auditsPerStore)} per store`
        }
        warning={
          audits !== null && usage.month.audits >= audits
            ? `Used up until ${planDay(usage.monthEnd)}`
            : undefined
        }
      />
      <Figure
        label="Pages crawled this month"
        used={usage.month.pages}
        note={
          plan.pagesPerAudit === null ? undefined : `Up to ${number(plan.pagesPerAudit)} per audit`
        }
      />
      <Figure
        label="Browser time this month"
        used={usage.month.browserMinutes}
        value={browserTime(usage.month.browserMinutes)}
        note="UI, UX and local speed checks"
      />
      <Figure
        label="AI tokens this month"
        used={usage.aiTokens}
        value={compact.format(usage.aiTokens)}
        note={plan.aiBudgetUsd === 0 ? 'AI isn’t part of this plan' : undefined}
      />
    </div>
  );
}

/** What the plan includes and leaves out, in the words of the rest of the app. */
function Coverage({ plan }: { plan: PlanUsageDto['plan'] }) {
  const features = [
    ...MODULE_ORDER.map((module) => ({
      name: MODULE_INFO[module].label,
      included: plan.modules.includes(module),
    })),
    { name: 'Figma comparison', included: plan.figma },
    { name: 'AI', included: plan.aiBudgetUsd !== 0 },
  ];
  const names = (included: boolean) =>
    features
      .filter((feature) => feature.included === included)
      .map((feature) => feature.name)
      .join(', ');
  return (
    <p className="text-sm">
      <span className="text-muted-foreground">Includes </span>
      {names(true)}
      {names(false) ? (
        <span className="text-muted-foreground">. Not included: {names(false)}</span>
      ) : null}
    </p>
  );
}

function StoresTable({ usage }: { usage: PlanUsageDto }) {
  const { auditsPerStore } = usage.plan;
  return (
    <div className="max-h-80 overflow-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Store</TableHead>
            <TableHead className="text-right">Audits</TableHead>
            <TableHead className="text-right">Pages</TableHead>
            <TableHead className="text-right">Browser time</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {usage.byStore.map((store) => (
            <TableRow key={store.projectId}>
              <TableCell>
                <Link
                  href={`/projects/${store.projectId}`}
                  className="font-medium underline-offset-4 hover:underline"
                >
                  {store.name}
                </Link>
                <span className="block text-xs text-muted-foreground">{store.domain}</span>
              </TableCell>
              <TableCell className="text-right tabular-nums">
                {number(store.audits)}
                {auditsPerStore === null ? '' : ` of ${number(auditsPerStore)}`}
              </TableCell>
              <TableCell className="text-right tabular-nums">{number(store.pages)}</TableCell>
              <TableCell className="text-right tabular-nums">
                {browserTime(store.browserMinutes)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** The workspace's plan, what it covers, and this month's use in all and per store (P13-01). */
export function PlanUsageCard() {
  const usage = usePlanUsage();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <GaugeIcon className="size-4" />
          Plan &amp; usage
          {usage.data ? <Badge variant="secondary">{usage.data.plan.name}</Badge> : null}
        </CardTitle>
        <CardDescription>
          {usage.data
            ? `${planMonth(usage.data.monthStart)} so far; the count starts over on ${planDay(usage.data.monthEnd)} (UTC). Audits that bring no results don’t count.`
            : 'What the workspace’s plan covers and what it used this month.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {usage.isPending ? (
          <LoadingRows rows={3} />
        ) : usage.isError ? (
          <ErrorState error={usage.error} onRetry={() => void usage.refetch()} />
        ) : (
          <>
            <Figures usage={usage.data} />
            <Coverage plan={usage.data.plan} />
            {usage.data.byStore.length > 0 ? (
              <StoresTable usage={usage.data} />
            ) : (
              <p className="text-sm text-muted-foreground">No stores yet.</p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
