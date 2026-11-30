'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type CreateOrganizationInput, createOrganizationSchema } from '@qa/core';
import { useForm } from 'react-hook-form';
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
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useCreateOrganization } from '@/lib/api/organizations';
import { applyServerErrors } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';

export function CreateOrganizationDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { switchOrganization } = useActiveOrg();
  const create = useCreateOrganization();
  const form = useForm<z.input<typeof createOrganizationSchema>, unknown, CreateOrganizationInput>({
    resolver: zodResolver(createOrganizationSchema),
    defaultValues: { name: '' },
  });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const organization = await create.mutateAsync(values);
      switchOrganization(organization.id);
      toast.success(`Switched to ${organization.name}`);
      form.reset();
      onOpenChange(false);
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['name']);
      if (message) {
        toast.error(message);
      }
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={(event) => void onSubmit(event)} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>New organization</DialogTitle>
            <DialogDescription>
              Organizations keep projects, members and audit data completely separate — e.g. one per
              agency client.
            </DialogDescription>
          </DialogHeader>
          <TextField
            label="Name"
            autoFocus
            error={form.formState.errors.name?.message}
            {...form.register('name')}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
