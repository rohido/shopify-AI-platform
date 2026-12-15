'use client';

import { ISSUE_STATUSES, type IssueDetailDto, type IssueStatus } from '@qa/core';
import { AlertTriangleIcon, CopyIcon, SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useAiUsage, useExplainIssue, useSuggestDescription } from '@/lib/api/ai';
import { useAddIssueComment, useIssue, useUpdateIssue } from '@/lib/api/issues';
import { useMembers } from '@/lib/api/organizations';
import { formatDateTime, formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { ISSUE_STATUS_META } from '@/lib/issues';
import { MODULE_INFO } from '@/lib/modules';
import { useActiveOrg } from '@/lib/org-context';
import { EvidenceView } from './evidence-view';
import { AdviceBadge, FindingTypeBadge, IssueStatusBadge, SeverityBadge } from './issue-badges';

const UNASSIGNED = 'unassigned';
const STATUS_ITEMS = ISSUE_STATUSES.map((status) => ({
  value: status,
  label: ISSUE_STATUS_META[status].label,
}));

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{title}</h3>
      {children}
    </section>
  );
}

function Workflow({ issue }: { issue: IssueDetailDto }) {
  const update = useUpdateIssue(issue.id);
  const members = useMembers();
  const memberItems = [
    { value: UNASSIGNED, label: 'Unassigned' },
    ...(members.data ?? []).map((member) => ({ value: member.userId, label: member.name })),
  ];
  const save = (input: { status?: IssueStatus; assigneeId?: string | null }, done: string) =>
    update.mutate(input, {
      onSuccess: () => toast.success(done),
      onError: (error) => toast.error(errorMessage(error)),
    });

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1 text-sm">
        <span className="text-muted-foreground">Status</span>
        <Select
          items={STATUS_ITEMS}
          value={issue.status}
          onValueChange={(value) =>
            value &&
            value !== issue.status &&
            save({ status: value as IssueStatus }, 'Status updated')
          }
          disabled={update.isPending}
        >
          <SelectTrigger className="w-full" aria-label="Issue status">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUS_ITEMS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="space-y-1 text-sm">
        <span className="text-muted-foreground">Assignee</span>
        <Select
          items={memberItems}
          value={issue.assignee?.id ?? UNASSIGNED}
          onValueChange={(value) =>
            value &&
            save(
              { assigneeId: value === UNASSIGNED ? null : value },
              value === UNASSIGNED ? 'Unassigned' : 'Assigned',
            )
          }
          disabled={update.isPending || members.isPending}
        >
          <SelectTrigger className="w-full" aria-label="Assignee">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {memberItems.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

function Comments({ issue, canComment }: { issue: IssueDetailDto; canComment: boolean }) {
  const [body, setBody] = useState('');
  const add = useAddIssueComment(issue.id);
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    add.mutate(body, {
      onSuccess: () => setBody(''),
      onError: (error) => toast.error(errorMessage(error)),
    });
  };
  return (
    <div className="space-y-3">
      {issue.comments.length === 0 ? (
        <p className="text-sm text-muted-foreground">No comments yet.</p>
      ) : (
        <ul className="space-y-3">
          {issue.comments.map((comment) => (
            <li key={comment.id} className="rounded-lg bg-muted/50 p-3 text-sm">
              <div className="mb-1 flex flex-wrap items-baseline justify-between gap-2">
                <span className="font-medium">{comment.author.name}</span>
                <time className="text-xs text-muted-foreground" dateTime={comment.createdAt}>
                  {formatRelative(comment.createdAt)}
                </time>
              </div>
              <p className="whitespace-pre-wrap break-words">{comment.body}</p>
            </li>
          ))}
        </ul>
      )}
      {canComment ? (
        <form onSubmit={submit} className="space-y-2">
          <label htmlFor="issue-comment" className="sr-only">
            Add a comment
          </label>
          <Textarea
            id="issue-comment"
            placeholder="Add a comment for your team…"
            value={body}
            maxLength={5000}
            onChange={(event) => setBody(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={add.isPending || body.trim() === ''}>
            Comment
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/** "Explain" (P12-03): the AI's plain-language take, on request; advisory next to the check's own text. */
function AiExplanation({ issueId }: { issueId: string }) {
  const explain = useExplainIssue();
  const answer = explain.data;
  return (
    <Section title="Explained by AI">
      {answer ? (
        <div className="space-y-2 rounded-lg border bg-muted/30 p-3 text-sm">
          <p>{answer.explanation}</p>
          <ol className="list-decimal space-y-1 pl-5">
            {answer.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">
            Written by {answer.model} — advisory; the check above stays the reference.
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <Button
            variant="outline"
            size="sm"
            disabled={explain.isPending}
            onClick={() => explain.mutate(issueId)}
          >
            {explain.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SparklesIcon data-icon="inline-start" />
            )}
            Explain in plain words
          </Button>
          {explain.isError ? (
            <p className="text-sm text-destructive" role="alert">
              {errorMessage(explain.error)}
            </p>
          ) : null}
        </div>
      )}
    </Section>
  );
}

/** A better description for the product an issue is about (P12-03): advisory, copy to use. */
function DescriptionSuggestion({
  projectId,
  externalId,
}: {
  projectId: string;
  externalId: string;
}) {
  const suggest = useSuggestDescription(projectId);
  const answer = suggest.data;
  return (
    <Section title="Better description (AI)">
      {answer ? (
        <div className="space-y-3 rounded-lg border bg-muted/30 p-3 text-sm">
          <p className="whitespace-pre-wrap">{answer.description}</p>
          {answer.checkFigures.length > 0 ? (
            <Alert>
              <AlertTriangleIcon />
              <AlertDescription>
                Check these figures before using it — they aren’t in the product’s data:{' '}
                {answer.checkFigures.join(', ')}
              </AlertDescription>
            </Alert>
          ) : null}
          {answer.changes.length > 0 ? (
            <div>
              <p className="text-xs font-medium text-muted-foreground">What changed</p>
              <ul className="list-disc pl-5">
                {answer.changes.map((change) => (
                  <li key={change}>{change}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {answer.missing.length > 0 ? (
            <div>
              <p className="text-xs font-medium text-muted-foreground">Add yourself</p>
              <ul className="list-disc pl-5">
                {answer.missing.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                void navigator.clipboard
                  .writeText(answer.description)
                  .then(() => toast.success('Description copied'))
              }
            >
              <CopyIcon data-icon="inline-start" />
              Copy
            </Button>
            <span className="text-xs text-muted-foreground">
              Written by {answer.model} — review before pasting it into Shopify.
            </span>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <Button
            variant="outline"
            size="sm"
            disabled={suggest.isPending}
            onClick={() => suggest.mutate(externalId)}
          >
            {suggest.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SparklesIcon data-icon="inline-start" />
            )}
            Suggest a better description
          </Button>
          {suggest.isError ? (
            <p className="text-sm text-destructive" role="alert">
              {errorMessage(suggest.error)}
            </p>
          ) : null}
        </div>
      )}
    </Section>
  );
}

function Detail({ issue }: { issue: IssueDetailDto }) {
  const { can } = useActiveOrg();
  const ai = useAiUsage();
  const latest = issue.occurrences[0];
  return (
    <div className="space-y-6 px-4 pb-8">
      <div className="flex flex-wrap items-center gap-1.5">
        <SeverityBadge severity={issue.severity} />
        <FindingTypeBadge findingType={issue.findingType} />
        {issue.advisory ? <AdviceBadge /> : null}
        <IssueStatusBadge status={issue.status} />
        <Badge variant="secondary">{MODULE_INFO[issue.module].label}</Badge>
        {issue.confidence < 1 ? (
          <Badge variant="outline">{Math.round(issue.confidence * 100)}% confidence</Badge>
        ) : null}
      </div>

      {issue.detail ? <p className="text-sm">{issue.detail}</p> : null}

      {can('MEMBER') ? <Workflow issue={issue} /> : null}

      <Section title="Why it matters">
        <p className="text-sm">{issue.description}</p>
      </Section>
      <Section title="How to fix">
        <p className="text-sm">{issue.recommendation}</p>
      </Section>

      {can('MEMBER') && ai.data?.enabled ? (
        <AiExplanation key={issue.id} issueId={issue.id} />
      ) : null}
      {can('MEMBER') && ai.data?.enabled && issue.entityType === 'PRODUCT' ? (
        <DescriptionSuggestion
          key={`${issue.id}-description`}
          projectId={issue.projectId}
          externalId={issue.entityKey}
        />
      ) : null}

      <Section title={latest ? `Evidence · ${formatDateTime(latest.detectedAt)}` : 'Evidence'}>
        <EvidenceView items={latest?.evidence ?? []} />
      </Section>

      <Section title={`Seen in ${issue.occurrenceCount} audit(s)`}>
        <ol className="space-y-1 text-sm">
          {issue.occurrences.map((occurrence) => (
            <li
              key={occurrence.testRunId}
              className="flex flex-wrap items-center justify-between gap-2"
            >
              <Link
                href={`/audits/${occurrence.testRunId}`}
                className="underline-offset-4 hover:underline"
              >
                {formatDateTime(occurrence.detectedAt)}
              </Link>
              <SeverityBadge severity={occurrence.severity} />
            </li>
          ))}
        </ol>
      </Section>

      <Section title="Comments">
        <Comments issue={issue} canComment={can('MEMBER')} />
      </Section>

      <Section title="History">
        <ol className="space-y-1.5 text-sm">
          {issue.history.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-baseline justify-between gap-2">
              <span>
                {entry.fromStatus ? `${ISSUE_STATUS_META[entry.fromStatus].label} → ` : ''}
                <span className="font-medium">{ISSUE_STATUS_META[entry.toStatus].label}</span>
                <span className="text-muted-foreground">
                  {' · '}
                  {entry.changedBy
                    ? entry.changedBy.name
                    : entry.reason === 'AUTO_RESOLVED'
                      ? 'verified by an audit'
                      : entry.reason === 'AUTO_REOPENED'
                        ? 'found again by an audit'
                        : 'detected by an audit'}
                </span>
              </span>
              <time className="text-xs text-muted-foreground" dateTime={entry.createdAt}>
                {formatRelative(entry.createdAt)}
              </time>
            </li>
          ))}
        </ol>
      </Section>
    </div>
  );
}

/** Side drawer with an issue's evidence, recommendation, workflow, comments and history. */
export function IssueDrawer({ issueId, onClose }: { issueId: string | null; onClose: () => void }) {
  const issue = useIssue(issueId);
  return (
    <Sheet open={issueId !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle className="pr-8">{issue.data?.title ?? 'Issue'}</SheetTitle>
          <SheetDescription className="break-all">
            {issue.data ? (issue.data.pageUrl ?? issue.data.entityKey) : 'Loading…'}
            {issue.data ? (
              <span className="mt-1 block font-mono text-xs">{issue.data.ruleId}</span>
            ) : null}
          </SheetDescription>
        </SheetHeader>
        {issue.isPending ? (
          <div className="px-4">
            <LoadingRows rows={6} />
          </div>
        ) : issue.isError ? (
          <div className="px-4">
            <ErrorState error={issue.error} onRetry={() => void issue.refetch()} />
          </div>
        ) : (
          <Detail issue={issue.data} />
        )}
      </SheetContent>
    </Sheet>
  );
}
