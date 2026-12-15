'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type LoginInput, loginSchema } from '@qa/core';
import { useRouter } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { AuthFormCard } from '@/components/auth/auth-form-card';
import { AuthLink } from '@/components/auth/auth-link';
import { useNextPath, useRedirectIfSignedIn } from '@/components/auth/use-redirect-if-signed-in';
import { TextField } from '@/components/common/text-field';
import { useLogin } from '@/lib/api/auth';
import { applyServerErrors } from '@/lib/forms';

function LoginForm() {
  useRedirectIfSignedIn();
  const router = useRouter();
  const next = useNextPath();
  const login = useLogin();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<z.input<typeof loginSchema>, unknown, LoginInput>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: '', password: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      await login.mutateAsync(values);
      router.replace(next);
    } catch (error) {
      setFormError(applyServerErrors(error, form.setError, ['email', 'password']));
    }
  });

  return (
    <AuthFormCard
      title="Welcome back"
      description="Sign in to continue auditing your stores."
      error={formError}
      submitLabel="Sign in"
      isSubmitting={isSubmitting}
      onSubmit={onSubmit}
      footer={
        <>
          New here?&nbsp;
          <AuthLink
            href={
              next === '/dashboard' ? '/register' : `/register?next=${encodeURIComponent(next)}`
            }
          >
            Create an account
          </AuthLink>
        </>
      }
    >
      <TextField
        label="Email"
        type="email"
        autoComplete="email"
        autoFocus
        error={errors.email?.message}
        {...form.register('email')}
      />
      <TextField
        label="Password"
        type="password"
        autoComplete="current-password"
        description={<AuthLink href="/forgot-password">Forgot your password?</AuthLink>}
        error={errors.password?.message}
        {...form.register('password')}
      />
    </AuthFormCard>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <title>Sign in</title>
      <LoginForm />
    </Suspense>
  );
}
