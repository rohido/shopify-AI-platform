'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type AddMemberInput, addMemberSchema } from '@qa/core';
import { UserPlusIcon } from 'lucide-react';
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
import { useAddMember } from '@/lib/api/organizations';
import { applyServerErrors } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';
import { ROLE_ITEMS } from './roles';

export function AddMemberDialog() {
  const [open, setOpen] = useState(false);
  const { can } = useActiveOrg();
  const add = useAddMember();
  const form = useForm<z.input<typeof addMemberSchema>, unknown, AddMemberInput>({
    resolver: zodResolver(addMemberSchema),
    defaultValues: { email: '', role: 'MEMBER' },
  });
  const { errors, isSubmitting } = form.formState;
  const assignable = ROLE_ITEMS.filter((item) => item.value !== 'OWNER' || can('OWNER'));

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const member = await add.mutateAsync(values);
      toast.success(`${member.name} added as ${member.role.toLowerCase()}`);
      form.reset();
      setOpen(false);
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['email', 'role']);
      if (message) {
        form.setError('email', { message });
      }
    }
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button>
            <UserPlusIcon data-icon="inline-start" />
            Add member
          </Button>
        }
      />
      <DialogContent>
        <form onSubmit={(event) => void onSubmit(event)} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Add a member</DialogTitle>
            <DialogDescription>
              They need an account already. Email invitations arrive in Phase 6.
            </DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <TextField
              label="Email"
              type="email"
              autoFocus
              error={errors.email?.message}
              {...form.register('email')}
            />
            <Controller
              control={form.control}
              name="role"
              render={({ field }) => (
                <Field>
                  <FieldLabel>Role</FieldLabel>
                  <Select
                    items={assignable}
                    value={field.value ?? 'MEMBER'}
                    onValueChange={(value) => value && field.onChange(value)}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {assignable.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label} — {item.description}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              )}
            />
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Add member
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
