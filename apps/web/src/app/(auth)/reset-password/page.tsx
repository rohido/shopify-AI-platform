'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { resetPasswordSchema } from '@qa/core';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { AuthFormCard } from '@/components/auth/auth-form-card';
import { AuthLink } from '@/components/auth/auth-link';
import { NewPasswordField } from '@/components/auth/new-password-field';
import { useResetPassword } from '@/lib/api/auth';
import { applyServerErrors } from '@/lib/forms';

const formSchema = resetPasswordSchema.pick({ password: true });
type FormValues = z.infer<typeof formSchema>;

/** Opened from the email. The token comes after the # so that no server ever logs it. */
export default function ResetPasswordPage() {
  const router = useRouter();
  const reset = useResetPassword();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { password: '' },
  });

  const onSubmit = form.handleSubmit(async ({ password }) => {
    setFormError(null);
    const token = window.location.hash.slice(1);
    if (!token) {
      setFormError('This address is incomplete: open the link in the email again.');
      return;
    }
    try {
      await reset.mutateAsync({ token, password });
      toast.success('Your new password is set. Sign in with it.');
      router.replace('/login');
    } catch (error) {
      setFormError(applyServerErrors(error, form.setError, ['password']));
    }
  });

  return (
    <>
      <title>Choose a new password</title>
      <AuthFormCard
        title="Choose a new password"
        description="You are signed out everywhere and sign in with the new one."
        error={formError}
        submitLabel="Set the password"
        isSubmitting={form.formState.isSubmitting}
        onSubmit={onSubmit}
        footer={<AuthLink href="/forgot-password">Ask for another link</AuthLink>}
      >
        <NewPasswordField
          label="New password"
          autoFocus
          error={form.formState.errors.password?.message}
          {...form.register('password')}
        />
      </AuthFormCard>
    </>
  );
}
