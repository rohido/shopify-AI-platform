'use client';

import type { InvitationPreviewDto } from '@qa/core';
import { AlertTriangleIcon, MailCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useLogout, useMe } from '@/lib/api/auth';
import { isApiError } from '@/lib/api/client';
import { useAcceptInvitation, useInvitationPreview } from '@/lib/api/invitations';
import { errorMessage } from '@/lib/forms';
import { rememberActiveOrganization } from '@/lib/org-context';

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{title}</CardTitle>
        <CardDescription>{children}</CardDescription>
      </CardHeader>
      <CardFooter>
        <Button
          variant="outline"
          className="w-full"
          render={<Link href="/" />}
          nativeButton={false}
        >
          Go to the app
        </Button>
      </CardFooter>
    </Card>
  );
}

function AcceptInvitation({
  token,
  invitation,
}: {
  token: string;
  invitation: InvitationPreviewDto;
}) {
  const router = useRouter();
  const me = useMe();
  const accept = useAcceptInvitation(token);
  const logout = useLogout();
  const here = encodeURIComponent(`/invite/${token}`);
  const user = me.data?.user ?? null;
  const role = invitation.role.toLowerCase();

  async function join() {
    try {
      const { organizationId } = await accept.mutateAsync();
      rememberActiveOrganization(organizationId);
      toast.success(`You joined ${invitation.organizationName}`);
      router.replace('/dashboard');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Card>
      <CardHeader>
        <span className="mb-2 flex size-10 items-center justify-center rounded-full bg-primary/10 text-primary">
          <MailCheckIcon className="size-5" />
        </span>
        <CardTitle className="text-xl">Join {invitation.organizationName}</CardTitle>
        <CardDescription>
          You are invited as {role === 'admin' ? 'an' : 'a'} {role}. The invitation is for{' '}
          <span className="font-medium text-foreground">{invitation.email}</span>.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {me.isPending ? (
          <Spinner className="mx-auto" />
        ) : user === null ? (
          <>
            <Button render={<Link href={`/login?next=${here}`} />} nativeButton={false}>
              Sign in to accept
            </Button>
            <Button
              variant="outline"
              render={<Link href={`/register?next=${here}`} />}
              nativeButton={false}
            >
              Create an account
            </Button>
          </>
        ) : user.email === invitation.email ? (
          <Button onClick={() => void join()} disabled={accept.isPending}>
            {accept.isPending ? <Spinner data-icon="inline-start" /> : null}
            Accept invitation
          </Button>
        ) : (
          <>
            <Alert>
              <AlertTriangleIcon />
              <AlertDescription>
                You are signed in as {user.email}. Sign in with {invitation.email} to accept.
              </AlertDescription>
            </Alert>
            <Button
              variant="outline"
              disabled={logout.isPending}
              onClick={() => logout.mutate(undefined, { onSettled: () => void me.refetch() })}
            >
              Sign out
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const preview = useInvitationPreview(token);

  return (
    <>
      <title>Invitation</title>
      {preview.isPending ? (
        <Spinner className="mx-auto" />
      ) : preview.isError ? (
        isApiError(preview.error) && preview.error.status < 500 ? (
          <Notice title="Invitation not valid">
            This link was revoked, already used, or mistyped. Ask for a new invitation.
          </Notice>
        ) : (
          <Notice title="Something went wrong">{errorMessage(preview.error)}</Notice>
        )
      ) : preview.data.expired ? (
        <Notice title="Invitation expired">
          Invitations are valid for 7 days. Ask {preview.data.organizationName} for a new one.
        </Notice>
      ) : (
        <AcceptInvitation token={token} invitation={preview.data} />
      )}
    </>
  );
}
