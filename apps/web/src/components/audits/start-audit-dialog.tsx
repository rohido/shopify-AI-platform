'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type AuditConfiguration,
  type AuditModule,
  auditConfigurationSchema,
  createTestRunSchema,
  type SecurityScanLevel,
} from '@qa/core';
import { InfoIcon, PlayIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { TextField } from '@/components/common/text-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { FieldError, FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';
import { usePlanUsage } from '@/lib/api/plans';
import { useStartTestRun } from '@/lib/api/test-runs';
import { formatNumber } from '@/lib/format';
import { applyServerErrors } from '@/lib/forms';
import { MODULE_INFO, MODULE_ORDER } from '@/lib/modules';
import { auditAllowance } from '@/lib/plans';
import { OFFERED_SCAN_LEVELS, SCAN_LEVEL_INFO } from '@/lib/security';
import { cn } from '@/lib/utils';

const formSchema = z.object({
  modules: createTestRunSchema.shape.modules,
  maxPages: auditConfigurationSchema.shape.maxPages,
  maxDepth: auditConfigurationSchema.shape.maxDepth,
  securityScanLevel: z.enum(OFFERED_SCAN_LEVELS),
});
type FormInput = z.input<typeof formSchema>;
type FormOutput = z.output<typeof formSchema>;

interface StartAuditProps {
  projectId: string;
  defaults: AuditConfiguration;
  /** The domain is verified: deeper security scan levels are open (D-057). */
  verified: boolean;
}

export function StartAuditDialog({ disabled, ...props }: StartAuditProps & { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button disabled={disabled}>
            <PlayIcon data-icon="inline-start" />
            Start audit
          </Button>
        }
      />
      <DialogContent className="sm:max-w-2xl">
        {open ? <StartAuditForm {...props} onClose={() => setOpen(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}

/** Mounted while the dialog is open, so it starts from the project's settings and plan of now. */
function StartAuditForm({
  projectId,
  defaults,
  verified,
  onClose,
}: StartAuditProps & { onClose: () => void }) {
  const usage = usePlanUsage();
  const allowance = auditAllowance(usage.data, projectId);
  /** Why a scan level can't be chosen here, or null when it can. */
  const unavailable = (level: SecurityScanLevel): string | null =>
    allowance.scanLevel(level) ??
    (level === 'PASSIVE' || verified ? null : 'Verify the domain in Settings first');
  const router = useRouter();
  const start = useStartTestRun(projectId);
  const form = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      modules: [...MODULE_ORDER],
      maxPages: defaults.maxPages,
      maxDepth: defaults.maxDepth,
      // A default the domain no longer allows starts at passive (the server would lower it too).
      securityScanLevel:
        defaults.securityScanLevel === 'STANDARD' && !unavailable('STANDARD')
          ? 'STANDARD'
          : 'PASSIVE',
    },
  });
  const { errors, isSubmitting } = form.formState;
  // The plan arrives after the form: what it doesn't cover is shown unchecked and never sent.
  const covered = (modules: readonly AuditModule[]) =>
    modules.filter((module) => allowance.module(module) === null);
  const modules = covered(form.watch('modules'));
  const security = modules.includes('SECURITY');
  const { pagesPerAudit } = allowance;
  const pagesHint =
    pagesPerAudit === null
      ? undefined
      : Number(form.watch('maxPages')) > pagesPerAudit
        ? `Your plan covers ${formatNumber(pagesPerAudit)}: the audit stops there`
        : `Your plan covers up to ${formatNumber(pagesPerAudit)} per audit`;
  const levelOf = (chosen: FormOutput['securityScanLevel']) =>
    unavailable(chosen) === null ? chosen : 'PASSIVE';

  const onSubmit = form.handleSubmit(async (values) => {
    const chosen = covered(values.modules);
    if (chosen.length === 0) {
      form.setError('modules', { message: 'Select at least one module' });
      return;
    }
    try {
      const { id } = await start.mutateAsync({
        modules: chosen,
        configuration: {
          maxPages: values.maxPages,
          maxDepth: values.maxDepth,
          ...(chosen.includes('SECURITY')
            ? { securityScanLevel: levelOf(values.securityScanLevel) }
            : {}),
        },
        // No level offered here needs an admin's consent (D-061).
        activeScanConsent: false,
      });
      toast.success('Audit started');
      onClose();
      router.push(`/audits/${id}`);
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['modules']);
      if (message) {
        form.setError('root', { message });
      }
    }
  });

  return (
    // On a low screen only the choices scroll: the button that starts the audit is always there.
    <form
      onSubmit={(event) => void onSubmit(event)}
      noValidate
      className="flex max-h-[calc(100dvh-4rem)] flex-col gap-4"
    >
      <DialogHeader>
        <DialogTitle>Start an audit</DialogTitle>
        <DialogDescription>Choose what to check. Results stream in live.</DialogDescription>
      </DialogHeader>
      <FieldGroup className="-mx-4 min-h-0 w-auto overflow-y-auto px-4 pb-1">
        <Controller
          control={form.control}
          name="modules"
          render={({ field }) => (
            <FieldSet>
              <FieldLegend variant="label">Modules</FieldLegend>
              <div className="grid gap-2 sm:grid-cols-2">
                {MODULE_ORDER.map((module: AuditModule) => {
                  const info = MODULE_INFO[module];
                  const reason = allowance.module(module);
                  return (
                    <label
                      key={module}
                      className={cn(
                        'flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-checked:border-primary/50 has-data-checked:bg-primary/5',
                        reason && 'cursor-not-allowed opacity-60',
                      )}
                    >
                      <Checkbox
                        checked={reason === null && field.value.includes(module)}
                        disabled={reason !== null}
                        onCheckedChange={(next) =>
                          field.onChange(
                            next
                              ? [...field.value, module]
                              : field.value.filter((value) => value !== module),
                          )
                        }
                      />
                      <span className="grid gap-0.5">
                        <span className="text-sm font-medium">{info.label}</span>
                        <span className="text-xs text-muted-foreground">
                          {reason ?? info.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <FieldError>{errors.modules?.message}</FieldError>
            </FieldSet>
          )}
        />
        <div className="grid grid-cols-2 gap-3">
          <TextField
            label="Max pages"
            type="number"
            min={1}
            max={5000}
            description={pagesHint}
            error={errors.maxPages?.message}
            {...form.register('maxPages', { valueAsNumber: true })}
          />
          <TextField
            label="Max depth"
            type="number"
            min={0}
            max={10}
            error={errors.maxDepth?.message}
            {...form.register('maxDepth', { valueAsNumber: true })}
          />
        </div>
        {security ? (
          <Controller
            control={form.control}
            name="securityScanLevel"
            render={({ field }) => (
              <FieldSet>
                <FieldLegend variant="label">Security scan level</FieldLegend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {OFFERED_SCAN_LEVELS.map((option) => {
                    const info = SCAN_LEVEL_INFO[option];
                    const reason = unavailable(option);
                    return (
                      <label
                        key={option}
                        className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-checked:border-primary/50 has-checked:bg-primary/5 has-disabled:cursor-not-allowed has-disabled:opacity-60"
                      >
                        <input
                          type="radio"
                          name={field.name}
                          value={option}
                          checked={levelOf(field.value) === option}
                          disabled={reason !== null}
                          onChange={() => field.onChange(option)}
                          className="mt-1 size-4 accent-primary"
                        />
                        <span className="grid gap-0.5">
                          <span className="text-sm font-medium">{info.label}</span>
                          <span className="text-xs text-muted-foreground">{info.description}</span>
                          {(reason ?? info.needs) ? (
                            <span className="text-xs text-muted-foreground">
                              {reason ?? info.needs}
                            </span>
                          ) : null}
                        </span>
                      </label>
                    );
                  })}
                </div>
              </FieldSet>
            )}
          />
        ) : null}
        {allowance.blocked ? (
          <Alert>
            <InfoIcon />
            <AlertDescription>{allowance.blocked}</AlertDescription>
          </Alert>
        ) : allowance.perStore !== null ? (
          <p className="text-xs text-muted-foreground">
            {allowance.used} of {allowance.perStore} audits of this store used this month
          </p>
        ) : null}
        {errors.root?.message ? (
          <p className="text-sm text-destructive" role="alert">
            {errors.root.message}
          </p>
        ) : null}
      </FieldGroup>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" disabled={isSubmitting || allowance.blocked !== null}>
          {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
          Start audit
        </Button>
      </DialogFooter>
    </form>
  );
}
