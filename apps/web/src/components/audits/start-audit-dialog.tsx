'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  ACTIVE_SCAN_CONSENT,
  type AuditConfiguration,
  type AuditModule,
  auditConfigurationSchema,
  createTestRunSchema,
  SECURITY_SCAN_LEVELS,
  type SecurityScanLevel,
} from '@qa/core';
import { PlayIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { TextField } from '@/components/common/text-field';
import { Badge } from '@/components/ui/badge';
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
import { useStartTestRun } from '@/lib/api/test-runs';
import { applyServerErrors } from '@/lib/forms';
import { MODULE_INFO, MODULE_ORDER } from '@/lib/modules';
import { SCAN_LEVEL_INFO } from '@/lib/security';

const formSchema = z.object({
  modules: createTestRunSchema.shape.modules,
  maxPages: auditConfigurationSchema.shape.maxPages,
  maxDepth: auditConfigurationSchema.shape.maxDepth,
  securityScanLevel: z.enum(SECURITY_SCAN_LEVELS),
  activeScanConsent: z.boolean(),
});
type FormInput = z.input<typeof formSchema>;
type FormOutput = z.output<typeof formSchema>;

export function StartAuditDialog({
  projectId,
  defaults,
  verified,
  canAuthorize,
  disabled,
}: {
  projectId: string;
  defaults: AuditConfiguration;
  /** The domain is verified: deeper security scan levels are open (D-057). */
  verified: boolean;
  /** The member may authorize active security tests (workspace admin or owner). */
  canAuthorize: boolean;
  disabled?: boolean;
}) {
  /** Why a scan level can't be chosen here, or null when it can. */
  const unavailable = (level: SecurityScanLevel): string | null =>
    level === 'PASSIVE'
      ? null
      : !verified
        ? 'Verify the domain in Settings first'
        : level === 'AUTHORIZED_ACTIVE' && !canAuthorize
          ? 'Only workspace admins can authorize active tests'
          : null;
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const start = useStartTestRun(projectId);
  const form = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      modules: [...MODULE_ORDER],
      maxPages: defaults.maxPages,
      maxDepth: defaults.maxDepth,
      // A default the domain no longer allows starts at passive (the server would lower it too).
      securityScanLevel: unavailable(defaults.securityScanLevel)
        ? 'PASSIVE'
        : defaults.securityScanLevel,
      activeScanConsent: false,
    },
  });
  const { errors, isSubmitting } = form.formState;
  const modules = form.watch('modules');
  const level = form.watch('securityScanLevel');
  const consent = form.watch('activeScanConsent');
  const security = modules.includes('SECURITY');
  const needsConsent = security && level === 'AUTHORIZED_ACTIVE';

  const onSubmit = form.handleSubmit(async (values) => {
    const auditsSecurity = values.modules.includes('SECURITY');
    try {
      const { id } = await start.mutateAsync({
        modules: values.modules,
        configuration: {
          maxPages: values.maxPages,
          maxDepth: values.maxDepth,
          ...(auditsSecurity ? { securityScanLevel: values.securityScanLevel } : {}),
        },
        activeScanConsent:
          auditsSecurity &&
          values.securityScanLevel === 'AUTHORIZED_ACTIVE' &&
          values.activeScanConsent,
      });
      toast.success('Audit started');
      setOpen(false);
      router.push(`/audits/${id}`);
    } catch (error) {
      const message = applyServerErrors(error, form.setError, ['modules']);
      if (message) {
        form.setError('root', { message });
      }
    }
  });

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
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={(event) => void onSubmit(event)} noValidate className="grid gap-5">
          <DialogHeader>
            <DialogTitle>Start an audit</DialogTitle>
            <DialogDescription>Choose what to check. Results stream in live.</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            <Controller
              control={form.control}
              name="modules"
              render={({ field }) => (
                <FieldSet>
                  <FieldLegend variant="label">Modules</FieldLegend>
                  <div className="grid gap-2">
                    {MODULE_ORDER.map((module: AuditModule) => {
                      const info = MODULE_INFO[module];
                      const checked = field.value.includes(module);
                      return (
                        <label
                          key={module}
                          className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 has-data-checked:border-primary/50 has-data-checked:bg-primary/5"
                        >
                          <Checkbox
                            checked={checked}
                            onCheckedChange={(next) =>
                              field.onChange(
                                next
                                  ? [...field.value, module]
                                  : field.value.filter((value) => value !== module),
                              )
                            }
                          />
                          <span className="grid gap-0.5">
                            <span className="flex items-center gap-2 text-sm font-medium">
                              {info.label}
                              <Badge variant="outline">{info.phase}</Badge>
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {info.description}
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
                    <div className="grid gap-2">
                      {SECURITY_SCAN_LEVELS.map((option) => {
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
                              checked={field.value === option}
                              disabled={reason !== null}
                              onChange={() => field.onChange(option)}
                              className="mt-1 size-4 accent-primary"
                            />
                            <span className="grid gap-0.5">
                              <span className="text-sm font-medium">{info.label}</span>
                              <span className="text-xs text-muted-foreground">
                                {info.description}
                              </span>
                              {info.needs ? (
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
            {needsConsent ? (
              <Controller
                control={form.control}
                name="activeScanConsent"
                render={({ field }) => (
                  <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={field.value}
                      onCheckedChange={(next) => field.onChange(next === true)}
                    />
                    <span>
                      {ACTIVE_SCAN_CONSENT} The confirmation is recorded with your name in the audit
                      log.
                    </span>
                  </label>
                )}
              />
            ) : null}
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
            <Button type="submit" disabled={isSubmitting || (needsConsent && !consent)}>
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Start audit
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
