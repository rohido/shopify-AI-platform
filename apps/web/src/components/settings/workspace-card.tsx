'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type UpdateOrganizationInput, updateOrganizationSchema } from '@qa/core';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { TextField } from '@/components/common/text-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useUpdateOrganization } from '@/lib/api/organizations';
import { applyServerErrors } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';

function RenameForm({ name }: { name: string }) {
  const update = useUpdateOrganization();
  const form = useForm<z.input<typeof updateOrganizationSchema>, unknown, UpdateOrganizationInput>({
    resolver: zodResolver(updateOrganizationSchema),
    defaultValues: { name },
  });
  const { errors, isDirty, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await update.mutateAsync(values);
      form.reset({ name: saved.name });
      toast.success('Workspace renamed');
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['name']);
      if (message) {
        toast.error(message);
      }
    }
  });

  return (
    <form
      onSubmit={(event) => void onSubmit(event)}
      noValidate
      className="flex max-w-xl flex-col gap-3 sm:flex-row sm:items-start"
    >
      <TextField
        label="Workspace name"
        description="Shown to its members, on invitations and in the switcher."
        autoComplete="organization"
        error={errors.name?.message}
        {...form.register('name')}
      />
      <Button type="submit" className="sm:mt-7" disabled={!isDirty || isSubmitting}>
        {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
        Save name
      </Button>
    </form>
  );
}

/** The workspace itself: its name (admins can change it) and the caller's place in it. */
export function WorkspaceCard() {
  const { organization, can } = useActiveOrg();
  return (
    <Card>
      <CardHeader>
        <CardTitle>{can('ADMIN') ? 'Workspace' : organization.name}</CardTitle>
        <CardDescription>
          Slug <code className="font-mono text-xs">{organization.slug}</code> · your role:{' '}
          {organization.role.toLowerCase()}
        </CardDescription>
      </CardHeader>
      {can('ADMIN') ? (
        <CardContent>
          {/* Another workspace picked in the switcher starts a fresh form. */}
          <RenameForm key={organization.id} name={organization.name} />
        </CardContent>
      ) : null}
    </Card>
  );
}
