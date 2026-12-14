'use client';

import type { CatalogKind, LinkSuggestionDto } from '@qa/core';
import { CheckIcon, LinkIcon, RotateCcwIcon, XIcon } from 'lucide-react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAiUsage, useDecideLinkSuggestion, useLinkSuggestions } from '@/lib/api/ai';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';

const KIND: Record<CatalogKind, string> = {
  PRODUCT: 'product',
  COLLECTION: 'collection',
  PAGE: 'page',
  ARTICLE: 'article',
};

/** The passage with the words to link highlighted (case-insensitive, first match). */
function Excerpt({ text, anchor }: { text: string; anchor: string }) {
  const at = text.toLowerCase().indexOf(anchor.toLowerCase());
  if (at === -1) {
    return <span>{text}</span>;
  }
  return (
    <span>
      {text.slice(0, at)}
      <mark className="rounded bg-primary/15 px-0.5 text-foreground">
        {text.slice(at, at + anchor.length)}
      </mark>
      {text.slice(at + anchor.length)}
    </span>
  );
}

function Suggestion({
  suggestion,
  projectId,
  editable,
}: {
  suggestion: LinkSuggestionDto;
  projectId: string;
  editable: boolean;
}) {
  const decide = useDecideLinkSuggestion(projectId);
  const set = (status: LinkSuggestionDto['status']) =>
    decide.mutate(
      { id: suggestion.id, status },
      { onError: (error) => toast.error(errorMessage(error)) },
    );
  return (
    <li className="space-y-1.5 rounded-lg border p-3 text-sm">
      <p>
        In the {KIND[suggestion.source.kind]} <strong>{suggestion.source.title}</strong>, link “
        {suggestion.anchorText}” to the {KIND[suggestion.target.kind]}{' '}
        <strong>{suggestion.target.title}</strong>
        <span className="text-muted-foreground"> ({suggestion.target.path})</span>
      </p>
      <p className="text-muted-foreground">
        <Excerpt text={suggestion.excerpt} anchor={suggestion.anchorText} />
      </p>
      <p className="text-xs text-muted-foreground">
        {suggestion.reason} ·{' '}
        {suggestion.target.reason === 'ORPHAN' ? 'no page links to it' : 'buried deep in the site'}
      </p>
      {editable ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {suggestion.status === 'OPEN' ? (
            <>
              <Button size="sm" disabled={decide.isPending} onClick={() => set('ACCEPTED')}>
                <CheckIcon data-icon="inline-start" />
                Accept
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={decide.isPending}
                onClick={() => set('DISMISSED')}
              >
                <XIcon data-icon="inline-start" />
                Dismiss
              </Button>
            </>
          ) : (
            <Button
              size="sm"
              variant="ghost"
              disabled={decide.isPending}
              onClick={() => set('OPEN')}
            >
              <RotateCcwIcon data-icon="inline-start" />
              Undo
            </Button>
          )}
        </div>
      ) : null}
    </li>
  );
}

/**
 * Internal-linking ideas from the AI (P12-03, D-069): passages of the store's own texts where a
 * link would help shoppers reach pages that need links. Nothing changes in the store: accepted
 * ideas are the merchant's to-do list until an audit finds the link.
 */
export function LinkSuggestionsCard({ projectId }: { projectId: string }) {
  const { can } = useActiveOrg();
  const ai = useAiUsage();
  const suggestions = useLinkSuggestions(projectId);
  const all = suggestions.data ?? [];
  if (suggestions.isSuccess && all.length === 0 && !ai.data?.enabled) {
    return null;
  }
  const open = all.filter((entry) => entry.status === 'OPEN');
  const accepted = all.filter((entry) => entry.status === 'ACCEPTED');
  const dismissed = all.length - open.length - accepted.length;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <LinkIcon className="size-4" />
          Linking ideas
          <Badge variant="outline">AI · advisory</Badge>
        </CardTitle>
        <CardDescription>
          Places in your own published texts where a link would help shoppers reach pages that
          nothing links to or that sit too many clicks deep. Nothing changes in your store: accepted
          ideas stay on your to-do list until an audit finds the link in place.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {suggestions.isPending ? (
          <LoadingRows rows={2} />
        ) : suggestions.isError ? (
          <ErrorState error={suggestions.error} onRetry={() => void suggestions.refetch()} />
        ) : all.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            No ideas yet. They appear after an audit finds pages that need links and your own texts
            mention them.
          </p>
        ) : (
          <>
            {open.length > 0 ? (
              <ul className="space-y-2">
                {open.map((entry) => (
                  <Suggestion
                    key={entry.id}
                    suggestion={entry}
                    projectId={projectId}
                    editable={can('MEMBER')}
                  />
                ))}
              </ul>
            ) : null}
            {accepted.length > 0 ? (
              <section className="space-y-2">
                <h3 className="text-sm font-medium">To do ({accepted.length})</h3>
                <ul className="space-y-2">
                  {accepted.map((entry) => (
                    <Suggestion
                      key={entry.id}
                      suggestion={entry}
                      projectId={projectId}
                      editable={can('MEMBER')}
                    />
                  ))}
                </ul>
              </section>
            ) : null}
            {dismissed > 0 ? (
              <p className="text-xs text-muted-foreground">{dismissed} dismissed</p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}
