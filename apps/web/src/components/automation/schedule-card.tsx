'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type AuditModule,
  type AuditScheduleDto,
  type AuditScheduleInput,
  auditScheduleSchema,
} from '@qa/core';
import { AlertTriangleIcon } from 'lucide-react';
import Link from 'next/link';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import type { z } from 'zod';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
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
import { Checkbox } from '@/components/ui/checkbox';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { useRemoveSchedule, useSaveSchedule, useSchedule } from '@/lib/api/automation';
import { formatDateTime, formatRelative } from '@/lib/format';
import { applyServerErrors, errorMessage } from '@/lib/forms';
import { MODULE_INFO, MODULE_ORDER } from '@/lib/modules';

type FormInput = z.input<typeof auditScheduleSchema>;

const FREQUENCY_ITEMS = [
  { value: 'DAILY', label: 'Daily' },
  { value: 'WEEKLY', label: 'Weekly' },
  { value: 'MONTHLY', label: 'Monthly' },
];
// Cron numbering: 0 is Sunday.
const WEEKDAY_ITEMS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
].map((label, index) => ({ value: String((index + 1) % 7), label }));
const MONTH_DAY_ITEMS = Array.from({ length: 28 }, (_, index) => ({
  value: String(index + 1),
  label: `Day ${index + 1}`,
}));
const HOUR_ITEMS = Array.from({ length: 24 }, (_, hour) => ({
  value: String(hour),
  label: `${String(hour).padStart(2, '0')}:00 UTC`,
}));

/** The same hour on the viewer's clock (today's offset, so a hint rather than a promise). */
function localTimeOf(hourUtc: number): string {
  const now = new Date();
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hourUtc));
  return at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function toForm(schedule: AuditScheduleDto | null): FormInput {
  return {
    frequency: schedule?.frequency ?? 'WEEKLY',
    dayOfWeek: schedule?.dayOfWeek ?? 1,
    dayOfMonth: schedule?.dayOfMonth ?? 1,
    hourUtc: schedule?.hourUtc ?? 6,
    modules: schedule?.modules ?? [...MODULE_ORDER],
    enabled: schedule?.enabled ?? true,
  };
}

function DaySelect({
  items,
  value,
  onChange,
  disabled,
}: {
  items: { value: string; label: string }[];
  value: number | null | undefined;
  onChange: (value: number) => void;
  disabled: boolean;
}) {
  return (
    <Field>
      <FieldLabel>Day</FieldLabel>
      <Select
        items={items}
        value={value === null || value === undefined ? null : String(value)}
        onValueChange={(next) => next !== null && onChange(Number(next))}
        disabled={disabled}
      >
        <SelectTrigger className="w-full" aria-label="Day">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

function ScheduleForm({
  projectId,
  schedule,
  editable,
}: {
  projectId: string;
  schedule: AuditScheduleDto | null;
  editable: boolean;
}) {
  const save = useSaveSchedule(projectId);
  const remove = useRemoveSchedule(projectId);
  const form = useForm<FormInput, unknown, AuditScheduleInput>({
    resolver: zodResolver(auditScheduleSchema),
    defaultValues: toForm(schedule),
  });
  const { errors, isSubmitting, isDirty } = form.formState;
  const frequency = form.watch('frequency');
  const hourUtc = form.watch('hourUtc');

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const saved = await save.mutateAsync(values);
      form.reset(toForm(saved));
      toast.success(saved.enabled ? 'Schedule saved' : 'Schedule saved (paused)');
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['frequency', 'modules']);
      if (message) {
        toast.error(message);
      }
    }
  });

  async function removeSchedule() {
    try {
      await remove.mutateAsync();
      toast.success('Schedule removed');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Card>
      <form
        onSubmit={(event) => void onSubmit(event)}
        noValidate
        className="flex flex-col gap-(--card-spacing)"
      >
        <CardHeader>
          <CardTitle>Scheduled audits</CardTitle>
          <CardDescription>
            Runs an audit automatically, even when nobody is signed in. Times are in UTC.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {schedule ? (
            <div className="grid gap-1 rounded-lg border bg-muted/40 p-3 text-sm">
              <div>
                <span className="text-muted-foreground">Next audit: </span>
                {schedule.enabled && schedule.nextRunAt
                  ? formatDateTime(schedule.nextRunAt)
                  : 'paused'}
              </div>
              {schedule.lastRunAt ? (
                <div>
                  <span className="text-muted-foreground">Last scheduled audit: </span>
                  {schedule.lastRunId ? (
                    <Link
                      href={`/audits/${schedule.lastRunId}`}
                      className="underline-offset-4 hover:underline"
                    >
                      {formatRelative(schedule.lastRunAt)}
                    </Link>
                  ) : (
                    formatRelative(schedule.lastRunAt)
                  )}
                </div>
              ) : null}
            </div>
          ) : null}
          {schedule?.lastError ? (
            <Alert variant="destructive">
              <AlertTriangleIcon />
              <AlertDescription>{schedule.lastError}</AlertDescription>
            </Alert>
          ) : null}
          <fieldset disabled={!editable}>
            <FieldGroup>
              <div className="grid gap-4 sm:grid-cols-3">
                <Controller
                  control={form.control}
                  name="frequency"
                  render={({ field }) => (
                    <Field data-invalid={errors.frequency ? true : undefined}>
                      <FieldLabel>Frequency</FieldLabel>
                      <Select
                        items={FREQUENCY_ITEMS}
                        value={field.value}
                        onValueChange={(value) => value && field.onChange(value)}
                        disabled={!editable}
                      >
                        <SelectTrigger className="w-full" aria-label="Frequency">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {FREQUENCY_ITEMS.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FieldError>{errors.frequency?.message}</FieldError>
                    </Field>
                  )}
                />
                {frequency === 'WEEKLY' ? (
                  <Controller
                    control={form.control}
                    name="dayOfWeek"
                    render={({ field }) => (
                      <DaySelect
                        items={WEEKDAY_ITEMS}
                        value={field.value}
                        onChange={field.onChange}
                        disabled={!editable}
                      />
                    )}
                  />
                ) : frequency === 'MONTHLY' ? (
                  <Controller
                    control={form.control}
                    name="dayOfMonth"
                    render={({ field }) => (
                      <DaySelect
                        items={MONTH_DAY_ITEMS}
                        value={field.value}
                        onChange={field.onChange}
                        disabled={!editable}
                      />
                    )}
                  />
                ) : null}
                <Controller
                  control={form.control}
                  name="hourUtc"
                  render={({ field }) => (
                    <Field>
                      <FieldLabel>Time</FieldLabel>
                      <Select
                        items={HOUR_ITEMS}
                        value={String(field.value)}
                        onValueChange={(value) => value !== null && field.onChange(Number(value))}
                        disabled={!editable}
                      >
                        <SelectTrigger className="w-full" aria-label="Time">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {HOUR_ITEMS.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                              {item.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <p className="text-xs text-muted-foreground">
                        {localTimeOf(hourUtc)} your time
                      </p>
                    </Field>
                  )}
                />
              </div>
              <Controller
                control={form.control}
                name="modules"
                render={({ field }) => (
                  <FieldSet>
                    <FieldLegend variant="label">Modules</FieldLegend>
                    <div className="flex flex-wrap gap-2">
                      {MODULE_ORDER.map((module: AuditModule) => (
                        <label
                          key={module}
                          className="flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-data-checked:border-primary/50 has-data-checked:bg-primary/5"
                        >
                          <Checkbox
                            checked={field.value.includes(module)}
                            onCheckedChange={(next) =>
                              field.onChange(
                                next
                                  ? [...field.value, module]
                                  : field.value.filter((value) => value !== module),
                              )
                            }
                            disabled={!editable}
                          />
                          {MODULE_INFO[module].label}
                        </label>
                      ))}
                    </div>
                    <FieldError>{errors.modules?.message}</FieldError>
                  </FieldSet>
                )}
              />
              <Controller
                control={form.control}
                name="enabled"
                render={({ field }) => (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="scheduleEnabled"
                      checked={field.value ?? true}
                      onCheckedChange={field.onChange}
                      disabled={!editable}
                    />
                    <Label htmlFor="scheduleEnabled" className="font-normal">
                      Active (untick to pause without losing the settings)
                    </Label>
                  </Field>
                )}
              />
            </FieldGroup>
          </fieldset>
        </CardContent>
        {editable ? (
          <CardFooter className="justify-end gap-2 pt-4">
            {schedule ? (
              <Button
                type="button"
                variant="outline"
                disabled={remove.isPending}
                onClick={() => void removeSchedule()}
              >
                Remove schedule
              </Button>
            ) : null}
            <Button type="submit" disabled={(schedule !== null && !isDirty) || isSubmitting}>
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              {schedule ? 'Save schedule' : 'Create schedule'}
            </Button>
          </CardFooter>
        ) : null}
      </form>
    </Card>
  );
}

export function ScheduleCard({ projectId, editable }: { projectId: string; editable: boolean }) {
  const schedule = useSchedule(projectId);
  if (schedule.isPending) {
    return <LoadingRows rows={3} />;
  }
  if (schedule.isError) {
    return <ErrorState error={schedule.error} onRetry={() => void schedule.refetch()} />;
  }
  return (
    <ScheduleForm
      key={schedule.data ? 'saved' : 'new'}
      projectId={projectId}
      schedule={schedule.data}
      editable={editable}
    />
  );
}
