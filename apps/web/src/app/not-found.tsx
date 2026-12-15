import Link from 'next/link';
import { Button } from '@/components/ui/button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from '@/components/ui/empty';

export default function NotFound() {
  return (
    <main className="flex min-h-svh items-center justify-center p-4">
      <Empty>
        <EmptyHeader>
          <EmptyTitle>
            <h1>There is no page here</h1>
          </EmptyTitle>
          <EmptyDescription>
            The address may be wrong, or what it led to was deleted.
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button nativeButton={false} render={<Link href="/dashboard" />}>
            Go to the dashboard
          </Button>
        </EmptyContent>
      </Empty>
    </main>
  );
}
