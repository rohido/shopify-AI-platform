'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  type AuditConfiguration,
  type AuditModule,
  auditConfigurationSchema,
  createTestRunSchema,
} from '@qa/core';
import { InfoIcon, PlayIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { TextField } from '@/components/common/text-field';
import { Alert, AlertDescription } from '@/components/ui/alert';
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

const formSchema = z.object({
  modules: createTestRunSchema.shape.modules,
  maxPages: auditConfigurationSchema.shape.maxPages,
  maxDepth: auditConfigurationSchema.shape.maxDepth,
});
type FormInput = z.input<typeof formSchema>;
type FormOutput = z.output<typeof formSchema>;

export function StartAuditDialog({
  projectId,
  defaults,
  disabled,
}: {
  projectId: string;
  defaults: AuditConfiguration;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const start = useStartTestRun(projectId);
  const form = useForm<FormInput, unknown, FormOutput>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      modules: [...MODULE_ORDER],
      maxPages: defaults.maxPages,
      maxDepth: defaults.maxDepth,
    },
  });
  const { errors, isSubmitting } = form.formState;

  const onSubmit = form.handleSubmit(async ({ modules, maxPages, maxDepth }) => {
    try {
      const { id } = await start.mutateAsync({ modules, configuration: { maxPages, maxDepth } });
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
          <Alert>
            <InfoIcon />
            <AlertDescription>
              Module engines are being delivered phase by phase. Until a module ships, its jobs
              finish as “Skipped” so the pipeline can be verified end to end.
            </AlertDescription>
          </Alert>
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
              Start audit
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
