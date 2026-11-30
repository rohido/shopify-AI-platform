'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type CreateProjectInput, createProjectSchema, PROJECT_ENVIRONMENTS } from '@qa/core';
import { PlusIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { TextField } from '@/components/common/text-field';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useCreateProject } from '@/lib/api/projects';
import { applyServerErrors } from '@/lib/forms';

const ENVIRONMENT_ITEMS = PROJECT_ENVIRONMENTS.map((value) => ({
  value,
  label: value.charAt(0) + value.slice(1).toLowerCase(),
}));

type FormInput = z.input<typeof createProjectSchema>;

export function CreateProjectDialog({ trigger }: { trigger?: React.ReactElement }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const create = useCreateProject();
  const form = useForm<FormInput, unknown, CreateProjectInput>({
    resolver: zodResolver(createProjectSchema),
    defaultValues: { name: '', websiteUrl: '', environment: 'PRODUCTION' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const project = await create.mutateAsync(values);
      toast.success(`Project "${project.name}" created`);
      setOpen(false);
      form.reset();
      router.push(`/projects/${project.id}`);
    } catch (error) {
      const message = applyServerErrors(error, form.setError, [
        'name',
        'websiteUrl',
        'environment',
      ]);
      if (message) {
        form.setError('root', { message });
      }
    }
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          trigger ?? (
            <Button>
              <PlusIcon data-icon="inline-start" />
              New project
            </Button>
          )
        }
      />
      <DialogContent>
        <form onSubmit={(event) => void onSubmit(event)} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>New project</DialogTitle>
            <DialogDescription>
              A project is one store you audit. Connecting Shopify for catalogue data comes later
              (Integrations).
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <TextField
              label="Project name"
              placeholder="Acme Skincare"
              autoFocus
              error={errors.name?.message}
              {...form.register('name')}
            />
            <TextField
              label="Store URL"
              placeholder="shop.example.com"
              inputMode="url"
              autoComplete="url"
              description="Your public storefront address. We audit the whole store from its home page."
              error={errors.websiteUrl?.message}
              {...form.register('websiteUrl')}
            />
            <Controller
              control={form.control}
              name="environment"
              render={({ field }) => (
                <Field>
                  <FieldLabel>Environment</FieldLabel>
                  <Select
                    items={ENVIRONMENT_ITEMS}
                    value={field.value ?? 'PRODUCTION'}
                    onValueChange={(value) => value && field.onChange(value)}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {ENVIRONMENT_ITEMS.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
            />
            {errors.root?.message ? (
              <p className="text-sm text-destructive" role="alert">
                {errors.root.message}
              </p>
            ) : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Create project
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
