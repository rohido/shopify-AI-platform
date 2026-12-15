'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type UpdateAccountInput, type UserDto, updateAccountSchema } from '@qa/core';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { TextField } from '@/components/common/text-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useMe, useUpdateAccount } from '@/lib/api/auth';
import { applyServerErrors } from '@/lib/forms';

function NameForm({ user }: { user: UserDto }) {
  const update = useUpdateAccount();
  const form = useForm<z.input<typeof updateAccountSchema>, unknown, UpdateAccountInput>({
    resolver: zodResolver(updateAccountSchema),
    defaultValues: { name: user.name },
  });
  const { errors, isDirty, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await update.mutateAsync(values);
      form.reset({ name: saved.user.name });
      toast.success('Name changed');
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
        label="Full name"
        description="What others in your workspaces see."
        autoComplete="name"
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

export function ProfileCard() {
  const { data } = useMe();
  return (
    <Card>
      <CardHeader>
        <CardTitle>Profile</CardTitle>
        <CardDescription>
          You sign in as <span className="font-medium text-foreground">{data?.user.email}</span>.
        </CardDescription>
      </CardHeader>
      <CardContent>{data ? <NameForm user={data.user} /> : null}</CardContent>
    </Card>
  );
}
