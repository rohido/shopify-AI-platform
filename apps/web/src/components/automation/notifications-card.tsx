'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { emailSchema, type NotificationSettingsDto } from '@qa/core';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useMe } from '@/lib/api/auth';
import { useNotificationSettings, useSaveNotificationSettings } from '@/lib/api/automation';
import { applyServerErrors } from '@/lib/forms';

const MAX_RECIPIENTS = 20;

function splitRecipients(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\s,;]+/)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

const formSchema = z.object({
  onCompletion: z.boolean(),
  onNewCritical: z.boolean(),
  recipients: z.string().superRefine((value, ctx) => {
    const emails = splitRecipients(value);
    const invalid = emails.filter((email) => !emailSchema.safeParse(email).success);
    if (invalid.length > 0) {
      ctx.addIssue({ code: 'custom', message: `Not an email address: ${invalid.join(', ')}` });
    } else if (emails.length > MAX_RECIPIENTS) {
      ctx.addIssue({ code: 'custom', message: `Up to ${MAX_RECIPIENTS} recipients` });
    }
  }),
});
type FormValues = z.infer<typeof formSchema>;

const toForm = (settings: NotificationSettingsDto): FormValues => ({
  onCompletion: settings.onCompletion,
  onNewCritical: settings.onNewCritical,
  recipients: settings.emails.join('\n'),
});

function NotificationsForm({
  projectId,
  settings,
  editable,
}: {
  projectId: string;
  settings: NotificationSettingsDto;
  editable: boolean;
}) {
  const me = useMe();
  const save = useSaveNotificationSettings(projectId);
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: toForm(settings),
  });
  const { errors, isSubmitting, isDirty } = form.formState;
  const recipients = splitRecipients(form.watch('recipients'));
  const myEmail = me.data?.user.email;

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await save.mutateAsync({
        onCompletion: values.onCompletion,
        onNewCritical: values.onNewCritical,
        emails: splitRecipients(values.recipients),
      });
      form.reset(toForm(saved));
      toast.success('Notification settings saved');
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['onCompletion', 'onNewCritical']);
      if (message) {
        form.setError('recipients', { message });
      }
    }
  });

  const toggles = [
    {
      name: 'onCompletion',
      label: 'When an audit finishes',
      description: 'Scores, severity counts and what is new or fixed since the previous audit.',
    },
    {
      name: 'onNewCritical',
      label: 'When an audit finds new critical issues',
      description: 'Only critical issues seen for the first time.',
    },
  ] as const;

  return (
    <Card>
      <form
        onSubmit={(event) => void onSubmit(event)}
        noValidate
        className="flex flex-col gap-(--card-spacing)"
      >
        <CardHeader>
          <CardTitle>Email notifications</CardTitle>
          <CardDescription>Who hears about this project&apos;s audits, and when.</CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={!editable}>
            <FieldGroup>
              {toggles.map((toggle) => (
                <Controller
                  key={toggle.name}
                  control={form.control}
                  name={toggle.name}
                  render={({ field }) => (
                    <Field orientation="horizontal" className="items-start">
                      <Checkbox
                        id={toggle.name}
                        checked={field.value}
                        onCheckedChange={field.onChange}
                        disabled={!editable}
                      />
                      <div className="grid gap-0.5">
                        <Label htmlFor={toggle.name} className="font-normal">
                          {toggle.label}
                        </Label>
                        <span className="text-xs text-muted-foreground">{toggle.description}</span>
                      </div>
                    </Field>
                  )}
                />
              ))}
              <Field data-invalid={errors.recipients ? true : undefined}>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor="recipients">Recipients</FieldLabel>
                  {editable && myEmail && !recipients.includes(myEmail) ? (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto p-0"
                      onClick={() =>
                        form.setValue('recipients', [...recipients, myEmail].join('\n'), {
                          shouldDirty: true,
                          shouldValidate: true,
                        })
                      }
                    >
                      Add my email
                    </Button>
                  ) : null}
                </div>
                <Textarea
                  id="recipients"
                  rows={3}
                  placeholder={'owner@store.com\nmarketing@agency.com'}
                  aria-invalid={errors.recipients ? true : undefined}
                  {...form.register('recipients')}
                />
                <FieldDescription>
                  {recipients.length === 0
                    ? 'Nobody receives these emails until you add an address.'
                    : `One address per line, up to ${MAX_RECIPIENTS}. They don't need an account.`}
                </FieldDescription>
                <FieldError>{errors.recipients?.message}</FieldError>
              </Field>
            </FieldGroup>
          </fieldset>
        </CardContent>
        {editable ? (
          <CardFooter className="justify-end pt-4">
            <Button type="submit" disabled={!isDirty || isSubmitting}>
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Save notifications
            </Button>
          </CardFooter>
        ) : null}
      </form>
    </Card>
  );
}

export function NotificationsCard({
  projectId,
  editable,
}: {
  projectId: string;
  editable: boolean;
}) {
  const settings = useNotificationSettings(projectId);
  if (settings.isPending) {
    return <LoadingRows rows={3} />;
  }
  if (settings.isError) {
    return <ErrorState error={settings.error} onRetry={() => void settings.refetch()} />;
  }
  return <NotificationsForm projectId={projectId} settings={settings.data} editable={editable} />;
}
