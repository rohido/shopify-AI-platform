'use client';

import { RotateCcwIcon } from 'lucide-react';
import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty';
import { reportError } from '@/lib/report-error';

/** What people see when a page breaks while rendering; the error itself goes to the operators. */
export function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => {
    reportError(error);
  }, [error]);
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          <h1>This page ran into a problem</h1>
        </EmptyTitle>
        <EmptyDescription>
          The error was reported. Try again; if it keeps happening, reload the page.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={reset}>
          <RotateCcwIcon data-icon="inline-start" />
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  );
}
