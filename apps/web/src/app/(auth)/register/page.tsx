'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type RegisterInput, registerSchema } from '@qa/core';
import { useRouter } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { AuthFormCard } from '@/components/auth/auth-form-card';
import { AuthLink } from '@/components/auth/auth-link';
import { NewPasswordField } from '@/components/auth/new-password-field';
import { useNextPath, useRedirectIfSignedIn } from '@/components/auth/use-redirect-if-signed-in';
import { TextField } from '@/components/common/text-field';
import { useRegister } from '@/lib/api/auth';
import { applyServerErrors } from '@/lib/forms';

function RegisterForm() {
  useRedirectIfSignedIn();
  const router = useRouter();
  const next = useNextPath();
  const register = useRegister();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<z.input<typeof registerSchema>, unknown, RegisterInput>({
    resolver: zodResolver(registerSchema),
    defaultValues: { name: '', email: '', password: '' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    try {
      await register.mutateAsync(values);
      router.replace(next);
    } catch (error) {
      setFormError(applyServerErrors(error, form.setError, ['name', 'email', 'password']));
    }
  });

  return (
    <AuthFormCard
      title="Create your account"
      description="You get a private workspace for your team’s stores."
      error={formError}
      submitLabel="Create account"
      isSubmitting={isSubmitting}
      onSubmit={onSubmit}
      footer={
        <>
          Already have an account?&nbsp;
          <AuthLink
            href={next === '/dashboard' ? '/login' : `/login?next=${encodeURIComponent(next)}`}
          >
            Sign in
          </AuthLink>
        </>
      }
    >
      <TextField
        label="Full name"
        autoComplete="name"
        autoFocus
        error={errors.name?.message}
        {...form.register('name')}
      />
      <TextField
        label="Work email"
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...form.register('email')}
      />
      <NewPasswordField
        label="Password"
        error={errors.password?.message}
        {...form.register('password')}
      />
    </AuthFormCard>
  );
}

export default function RegisterPage() {
  return (
    <Suspense>
      <title>Create account</title>
      <RegisterForm />
    </Suspense>
  );
}
