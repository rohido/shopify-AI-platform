'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type CreateOrganizationInput, createOrganizationSchema } from '@qa/core';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { TextField } from '@/components/common/text-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useLogout } from '@/lib/api/auth';
import { useCreateOrganization } from '@/lib/api/organizations';
import { applyServerErrors } from '@/lib/forms';

/** Someone whose last workspace was deleted, or who was removed from it: start a new one. */
export function NoWorkspace() {
  const router = useRouter();
  const logout = useLogout();
  const create = useCreateOrganization();
  const form = useForm<z.input<typeof createOrganizationSchema>, unknown, CreateOrganizationInput>({
    resolver: zodResolver(createOrganizationSchema),
    defaultValues: { name: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      // Refreshes who the user is, which opens the app with the new workspace.
      await create.mutateAsync(values);
      router.replace('/dashboard');
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['name']);
      if (message) {
        toast.error(message);
      }
    }
  });

  async function signOut() {
    await logout.mutateAsync().catch(() => undefined);
    router.replace('/login');
  }

  return (
    <main className="mx-auto flex min-h-svh max-w-md items-center p-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle>
            <h1>You’re not in any workspace</h1>
          </CardTitle>
          <CardDescription>
            Create one for your stores, or open the link of an invitation you received.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={(event) => void onSubmit(event)} noValidate className="grid gap-4">
            <TextField
              label="Workspace name"
              autoComplete="organization"
              error={form.formState.errors.name?.message}
              {...form.register('name')}
            />
            <div className="flex flex-wrap justify-between gap-2">
              <div className="flex gap-1">
                <Button type="button" variant="ghost" onClick={() => void signOut()}>
                  Sign out
                </Button>
                <Button variant="ghost" render={<Link href="/account" />} nativeButton={false}>
                  Your account
                </Button>
              </div>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? <Spinner data-icon="inline-start" /> : null}
                Create workspace
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
