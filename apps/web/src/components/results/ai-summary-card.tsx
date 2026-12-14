import type { TestRunDetailDto } from '@qa/core';
import { SparklesIcon } from 'lucide-react';
import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';

/** Links to the audit's findings of each check the summary names. */
function Checks({ runId, ruleIds }: { runId: string; ruleIds: string[] }) {
  return (
    <span className="flex flex-wrap gap-1.5">
      {ruleIds.map((ruleId) => (
        <Link
          key={ruleId}
          href={`/issues?testRunId=${runId}&ruleId=${encodeURIComponent(ruleId)}`}
          className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground underline-offset-4 hover:underline"
        >
          {ruleId}
        </Link>
      ))}
    </span>
  );
}

/**
 * The AI summary of an audit (P12-03, D-066): what matters most, what to fix first and which
 * findings share a cause. Advisory: the findings and scores come from the checks themselves.
 */
export function AiSummaryCard({ run }: { run: TestRunDetailDto }) {
  const summary = run.aiSummary;
  if (!summary) {
    return null;
  }
  const title = (
    <CardTitle className="flex flex-wrap items-center gap-2">
      <SparklesIcon className="size-4" />
      AI summary
      <Badge variant="outline">advisory</Badge>
    </CardTitle>
  );
  if (summary.status === 'PENDING') {
    return (
      <Card size="sm">
        <CardHeader>
          {title}
          <CardDescription className="flex items-center gap-2">
            <Spinner />
            Writing a summary of this audit…
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  if (summary.status !== 'READY') {
    return (
      <Card size="sm">
        <CardHeader>
          {title}
          <CardDescription>
            {summary.status === 'FAILED' ? 'No summary: ' : ''}
            {summary.message}
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader>
        {title}
        <CardDescription className="text-base font-medium text-foreground">
          {summary.headline}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div className="space-y-2">
          {summary.summary
            .split(/\n\s*\n/)
            .filter((paragraph) => paragraph.trim() !== '')
            .map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
        </div>
        {summary.priorities.length > 0 ? (
          <section className="space-y-2">
            <h3 className="font-medium">Fix first</h3>
            <ol className="list-decimal space-y-2 pl-5">
              {summary.priorities.map((priority) => (
                <li key={priority.title} className="space-y-1">
                  <span className="font-medium">{priority.title}</span>
                  <span className="text-muted-foreground"> — {priority.why}</span>
                  <Checks runId={run.id} ruleIds={priority.ruleIds} />
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {summary.themes.length > 0 ? (
          <section className="space-y-2">
            <h3 className="font-medium">Problems that share a cause</h3>
            <ul className="space-y-2">
              {summary.themes.map((theme) => (
                <li key={theme.title} className="space-y-1">
                  <span className="font-medium">{theme.title}</span>
                  <span className="text-muted-foreground"> — {theme.explanation}</span>
                  <Checks runId={run.id} ruleIds={theme.ruleIds} />
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Written by {summary.model} from this audit’s check counts — no store data is sent.
          Findings and scores come from the checks themselves.
        </p>
      </CardContent>
    </Card>
  );
}
