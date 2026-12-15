'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type ForgotPasswordInput, forgotPasswordSchema } from '@qa/core';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { AuthFormCard } from '@/components/auth/auth-form-card';
import { AuthLink } from '@/components/auth/auth-link';
import { TextField } from '@/components/common/text-field';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useForgotPassword } from '@/lib/api/auth';
import { applyServerErrors } from '@/lib/forms';

export default function ForgotPasswordPage() {
  const forgot = useForgotPassword();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<z.input<typeof forgotPasswordSchema>, unknown, ForgotPasswordInput>({
    resolver: zodResolver(forgotPasswordSchema),
    defaultValues: { email: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      await forgot.mutateAsync(values);
    } catch (error) {
      setFormError(applyServerErrors(error, form.setError, ['email']));
    }
  });

  if (forgot.isSuccess) {
    return (
      <Card>
        <title>Check your email</title>
        <CardHeader>
          <CardTitle className="text-xl">Check your email</CardTitle>
          <CardDescription>
            If {forgot.variables.email} has an account, a link to choose a new password is on its
            way. It works once, for an hour.
          </CardDescription>
        </CardHeader>
        <CardContent className="text-sm">
          <AuthLink href="/login">Back to sign in</AuthLink>
        </CardContent>
      </Card>
    );
  }
  return (
    <>
      <title>Forgot password</title>
      <AuthFormCard
        title="Forgot your password?"
        description="We send a link to choose a new one."
        error={formError}
        submitLabel="Send the link"
        isSubmitting={form.formState.isSubmitting}
        onSubmit={onSubmit}
        footer={<AuthLink href="/login">Back to sign in</AuthLink>}
      >
        <TextField
          label="Email"
          type="email"
          autoComplete="email"
          autoFocus
          error={form.formState.errors.email?.message}
          {...form.register('email')}
        />
      </AuthFormCard>
    </>
  );
}
