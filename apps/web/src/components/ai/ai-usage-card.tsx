'use client';

import { type AiUsageDto, updateAiBudgetSchema } from '@qa/core';
import { InfoIcon, SparklesIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { TextField } from '@/components/common/text-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { AI_TASK_LABELS, formatUsd } from '@/lib/ai';
import { useAiUsage, useUpdateAiBudget } from '@/lib/api/ai';
import { formatDate } from '@/lib/format';
import { errorMessage } from '@/lib/forms';

const tokens = (count: number) => count.toLocaleString('en-US');

function BudgetForm({ usage }: { usage: AiUsageDto }) {
  const update = useUpdateAiBudget();
  const [value, setValue] = useState(usage.customBudgetUsd?.toString() ?? '');
  const [error, setError] = useState<string>();

  async function save(monthlyBudgetUsd: number | null) {
    setError(undefined);
    try {
      const saved = await update.mutateAsync({ monthlyBudgetUsd });
      setValue(saved.customBudgetUsd?.toString() ?? '');
      toast.success(
        saved.customBudgetUsd === null
          ? 'Budget back to the platform default'
          : `Monthly AI budget set to ${formatUsd(saved.budgetUsd)}`,
      );
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <form
      noValidate
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const parsed = updateAiBudgetSchema.safeParse({
          monthlyBudgetUsd: value.trim() === '' ? Number.NaN : Number(value),
        });
        if (!parsed.success) {
          setError(parsed.error.issues[0]?.message ?? 'Enter an amount in US dollars');
          return;
        }
        void save(parsed.data.monthlyBudgetUsd);
      }}
    >
      <div className="w-full sm:w-56">
        <TextField
          label="Monthly budget (USD)"
          type="number"
          inputMode="decimal"
          min={0}
          step={0.01}
          placeholder={`Default: ${formatUsd(usage.budgetUsd)}`}
          description={
            usage.planBudgetUsd === null
              ? undefined
              : `Your plan covers up to ${formatUsd(usage.planBudgetUsd)} a month`
          }
          value={value}
          error={error}
          onChange={(event) => setValue(event.target.value)}
        />
      </div>
      <Button type="submit" disabled={update.isPending}>
        Save
      </Button>
      {usage.customBudgetUsd !== null ? (
        <Button
          type="button"
          variant="outline"
          disabled={update.isPending}
          onClick={() => void save(null)}
        >
          Use the default
        </Button>
      ) : null}
    </form>
  );
}

/** Where the month's budget comes from, unless an admin set it. */
function budgetSource({ customBudgetUsd, budgetUsd, planBudgetUsd }: AiUsageDto): string {
  if (customBudgetUsd !== null) {
    return '';
  }
  return budgetUsd === planBudgetUsd ? ' (what the plan covers)' : ' (platform default)';
}

/** Requests, tokens and spend of the month, in all and by task. */
function Spending({ usage }: { usage: AiUsageDto }) {
  return (
    <>
      <div className="space-y-2">
        <p className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
          <span className="text-lg font-medium tabular-nums">{formatUsd(usage.spentUsd)}</span>
          <span className="text-muted-foreground">
            of {formatUsd(usage.budgetUsd)}
            {budgetSource(usage)}
          </span>
        </p>
        <Progress
          value={
            usage.budgetUsd === 0 ? 100 : Math.min(100, (usage.spentUsd / usage.budgetUsd) * 100)
          }
          aria-label="AI budget used this month"
        />
        <p className="text-sm text-muted-foreground">
          {usage.calls} {usage.calls === 1 ? 'request' : 'requests'} · {usage.cachedCalls} answered
          from the cache
          {usage.failedCalls > 0 ? ` · ${usage.failedCalls} failed` : ''} ·{' '}
          {tokens(usage.inputTokens)} tokens in ({tokens(usage.cachedInputTokens)} cached),{' '}
          {tokens(usage.outputTokens)} out
        </p>
        <p className="text-sm text-muted-foreground">
          {usage.privateDataAllowed
            ? 'Data only the store’s admin sees may be sent to the AI provider.'
            : 'Only what the storefront shows publicly is sent to the AI provider, without email addresses, phone numbers or credentials.'}
        </p>
      </div>
      {usage.byTask.length > 0 ? (
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Task</TableHead>
                <TableHead>Model</TableHead>
                <TableHead className="text-right">Requests</TableHead>
                <TableHead className="text-right">From cache</TableHead>
                <TableHead className="text-right">Spent</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {usage.byTask.map((row) => (
                <TableRow key={row.task}>
                  <TableCell>{AI_TASK_LABELS[row.task]}</TableCell>
                  <TableCell className="font-mono text-xs">{row.model}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.calls}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.cachedCalls}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {formatUsd(row.spentUsd)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">No AI requests this month.</p>
      )}
    </>
  );
}

/**
 * The workspace's AI spend this month against its budget (P12-02): requests, answers from the
 * cache, tokens and spend by task. Admins set the budget; AI stops for the month when it's used.
 */
export function AiUsageCard({ editable }: { editable: boolean }) {
  const usage = useAiUsage();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <SparklesIcon className="size-4" />
          AI usage
          {usage.data && !usage.data.enabled ? <Badge variant="secondary">Off</Badge> : null}
        </CardTitle>
        <CardDescription>
          {usage.data
            ? `Since ${formatDate(usage.data.monthStart)}. AI explains and suggests; every check runs without it, and it stops for the month when the budget is used.`
            : 'This month’s AI spend against the workspace’s budget.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {usage.isPending ? (
          <LoadingRows rows={2} />
        ) : usage.isError ? (
          <ErrorState error={usage.error} onRetry={() => void usage.refetch()} />
        ) : (
          <>
            {usage.data.enabled ? null : (
              <Alert>
                <InfoIcon />
                <AlertDescription>
                  {usage.data.includedInPlan
                    ? 'No AI provider is configured on this platform, so audits run without AI.'
                    : 'AI isn’t part of this workspace’s plan, so audits run without it.'}
                </AlertDescription>
              </Alert>
            )}
            {usage.data.includedInPlan || usage.data.calls > 0 ? (
              <Spending usage={usage.data} />
            ) : null}
            {editable && usage.data.includedInPlan ? <BudgetForm usage={usage.data} /> : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
