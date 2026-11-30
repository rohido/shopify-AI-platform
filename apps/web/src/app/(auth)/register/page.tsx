'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type RegisterInput, registerSchema } from '@qa/core';
import { AlertTriangleIcon } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Suspense, useState } from 'react';
import { useForm } from 'react-hook-form';
import type { z } from 'zod';
import { useNextPath, useRedirectIfSignedIn } from '@/components/auth/use-redirect-if-signed-in';
import { TextField } from '@/components/common/text-field';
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
import { FieldGroup } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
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
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Create your account</CardTitle>
        <CardDescription>You get a private workspace for your team&apos;s stores.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void onSubmit(event)} noValidate>
          <FieldGroup>
            {formError ? (
              <Alert variant="destructive">
                <AlertTriangleIcon />
                <AlertDescription>{formError}</AlertDescription>
              </Alert>
            ) : null}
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
            <TextField
              label="Password"
              type="password"
              autoComplete="new-password"
              description="At least 10 characters. A short phrase works well."
              error={errors.password?.message}
              {...form.register('password')}
            />
            <Button type="submit" disabled={isSubmitting} className="w-full">
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Create account
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="justify-center text-sm text-muted-foreground">
        Already have an account?&nbsp;
        <Link
          href={next === '/dashboard' ? '/login' : `/login?next=${encodeURIComponent(next)}`}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          Sign in
        </Link>
      </CardFooter>
    </Card>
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
