'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type ChangePasswordInput, changePasswordSchema } from '@qa/core';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { NewPasswordField } from '@/components/auth/new-password-field';
import { TextField } from '@/components/common/text-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useChangePassword } from '@/lib/api/auth';
import { applyServerErrors } from '@/lib/forms';

export function PasswordCard() {
  const change = useChangePassword();
  const form = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: '', newPassword: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      await change.mutateAsync(values);
      form.reset();
      toast.success('Password changed. Other devices are signed out.');
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['currentPassword', 'newPassword']);
      if (message) {
        toast.error(message);
      }
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Password</CardTitle>
        <CardDescription>Changing it signs you out on every other device.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void onSubmit(event)} noValidate className="grid max-w-sm gap-4">
          <TextField
            label="Current password"
            type="password"
            autoComplete="current-password"
            error={errors.currentPassword?.message}
            {...form.register('currentPassword')}
          />
          <NewPasswordField
            label="New password"
            error={errors.newPassword?.message}
            {...form.register('newPassword')}
          />
          <Button type="submit" className="justify-self-start" disabled={isSubmitting}>
            {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
            Change password
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
