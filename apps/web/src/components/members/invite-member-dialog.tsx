'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { type CreateInvitationInput, createInvitationSchema } from '@qa/core';
import { MailPlusIcon } from 'lucide-react';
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
import { useCreateInvitation } from '@/lib/api/invitations';
import { applyServerErrors } from '@/lib/forms';
import { ROLE_ITEMS } from './roles';

/** Owners are made by promotion, never by invitation. */
const INVITABLE_ROLES = ROLE_ITEMS.filter((item) => item.value !== 'OWNER');

export function InviteMemberDialog() {
  const [open, setOpen] = useState(false);
  const invite = useCreateInvitation();
  const form = useForm<z.input<typeof createInvitationSchema>, unknown, CreateInvitationInput>({
    resolver: zodResolver(createInvitationSchema),
    defaultValues: { email: '', role: 'MEMBER' },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const invitation = await invite.mutateAsync(values);
      toast.success(`Invitation sent to ${invitation.email}`);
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
            <MailPlusIcon data-icon="inline-start" />
            Invite member
          </Button>
        }
      />
      <DialogContent>
        <form onSubmit={(event) => void onSubmit(event)} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Invite a member</DialogTitle>
            <DialogDescription>
              We email a link valid for 7 days. They join after signing in or creating an account
              with this address.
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
                    items={INVITABLE_ROLES}
                    value={field.value ?? 'MEMBER'}
                    onValueChange={(value) => value && field.onChange(value)}
                  >
                    <SelectTrigger className="w-full" aria-label="Role">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {INVITABLE_ROLES.map((item) => (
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
              Send invitation
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
