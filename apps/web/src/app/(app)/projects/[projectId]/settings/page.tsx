'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import {
  auditConfigurationSchema,
  createProjectSchema,
  PROJECT_ENVIRONMENTS,
  type ProjectDto,
  websiteUrlSchema,
} from '@qa/core';
import { Trash2Icon } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useId } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { toast } from 'sonner';
import { z } from 'zod';
import { NotificationsCard } from '@/components/automation/notifications-card';
import { ScheduleCard } from '@/components/automation/schedule-card';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { TextField } from '@/components/common/text-field';
import {
  CrawlerAccessCard,
  StorefrontPasswordCard,
  VerificationCard,
} from '@/components/projects/access-cards';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useDeleteProject, useProject, useUpdateProject } from '@/lib/api/projects';
import { applyServerErrors, errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';
import { OFFERED_SCAN_LEVELS, SCAN_LEVEL_INFO } from '@/lib/security';

const SCAN_LEVEL_ITEMS = OFFERED_SCAN_LEVELS.map((value) => ({
  value,
  label: SCAN_LEVEL_INFO[value].label,
}));

/** What CSS understands; only a browser can tell. */
function isSelector(value: string): boolean {
  try {
    document.createDocumentFragment().querySelector(value);
    return true;
  } catch {
    return false;
  }
}

/** One selector per line. */
const maskListSchema = z
  .string()
  .transform((text) =>
    text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean),
  )
  .superRefine((selectors, ctx) => {
    const wrong = selectors.find((selector) => !isSelector(selector));
    if (wrong) {
      ctx.addIssue({ code: 'custom', message: `“${wrong}” isn’t a CSS selector` });
    }
  })
  .pipe(auditConfigurationSchema.shape.maskSelectors.unwrap());

const settingsSchema = z.object({
  name: createProjectSchema.shape.name,
  websiteUrl: websiteUrlSchema,
  environment: z.enum(PROJECT_ENVIRONMENTS),
  maxPages: auditConfigurationSchema.shape.maxPages,
  maxDepth: auditConfigurationSchema.shape.maxDepth,
  includeExternalLinks: z.boolean(),
  enableFigmaComparison: z.boolean(),
  maskSelectors: maskListSchema,
  enableAiAnalysis: z.boolean(),
  enableAiUxReview: z.boolean(),
  securityScanLevel: z.enum(OFFERED_SCAN_LEVELS),
});
type SettingsInput = z.input<typeof settingsSchema>;
type SettingsOutput = z.output<typeof settingsSchema>;

const ENVIRONMENT_ITEMS = PROJECT_ENVIRONMENTS.map((value) => ({
  value,
  label: value.charAt(0) + value.slice(1).toLowerCase(),
}));

/** A project's settings as the form shows them. */
function formValues(project: ProjectDto): SettingsInput {
  const { configuration } = project;
  return {
    name: project.name,
    websiteUrl: project.websiteUrl,
    environment: project.environment,
    maxPages: configuration.maxPages,
    maxDepth: configuration.maxDepth,
    includeExternalLinks: configuration.includeExternalLinks,
    enableFigmaComparison: configuration.enableFigmaComparison,
    maskSelectors: configuration.maskSelectors.join('\n'),
    enableAiAnalysis: configuration.enableAiAnalysis,
    enableAiUxReview: configuration.enableAiUxReview,
    securityScanLevel: defaultScanLevel(project),
  };
}

function SettingsForm({ project, editable }: { project: ProjectDto; editable: boolean }) {
  const update = useUpdateProject(project.id);
  const masksId = useId();
  const form = useForm<SettingsInput, unknown, SettingsOutput>({
    resolver: zodResolver(settingsSchema),
    defaultValues: formValues(project),
  });
  const { errors, isSubmitting, isDirty } = form.formState;
  const aiOn = useWatch({ control: form.control, name: 'enableAiAnalysis' });

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const { name, websiteUrl, environment, ...configuration } = values;
      const saved = await update.mutateAsync({ name, websiteUrl, environment, configuration });
      form.reset(formValues(saved));
      toast.success('Settings saved');
    } catch (error) {
      const message = applyServerErrors(error, form.setError, [
        'name',
        'websiteUrl',
        'environment',
      ]);
      if (message) {
        toast.error(message);
      }
    }
  });

  return (
    <Card>
      <form
        className="flex flex-col gap-(--card-spacing)"
        onSubmit={(event) => void onSubmit(event)}
        noValidate
      >
        <CardHeader>
          <CardTitle>Project settings</CardTitle>
          <CardDescription>
            Defaults used by every audit of this store; each run can still override crawl limits.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <fieldset disabled={!editable}>
            <FieldGroup>
              <div className="grid gap-4 md:grid-cols-2">
                <TextField
                  label="Project name"
                  error={errors.name?.message}
                  {...form.register('name')}
                />
                <TextField
                  label="Store URL"
                  inputMode="url"
                  error={errors.websiteUrl?.message}
                  {...form.register('websiteUrl')}
                />
              </div>
              <div className="grid gap-4 md:grid-cols-3">
                <Controller
                  control={form.control}
                  name="environment"
                  render={({ field }) => (
                    <Field>
                      <FieldLabel>Environment</FieldLabel>
                      <Select
                        items={ENVIRONMENT_ITEMS}
                        value={field.value}
                        onValueChange={(value) => value && field.onChange(value)}
                        disabled={!editable}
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
                <TextField
                  label="Max pages per audit"
                  type="number"
                  min={1}
                  max={5000}
                  error={errors.maxPages?.message}
                  {...form.register('maxPages', { valueAsNumber: true })}
                />
                <TextField
                  label="Max crawl depth"
                  type="number"
                  min={0}
                  max={10}
                  error={errors.maxDepth?.message}
                  {...form.register('maxDepth', { valueAsNumber: true })}
                />
              </div>
              <Controller
                control={form.control}
                name="securityScanLevel"
                render={({ field }) => (
                  <Field>
                    <FieldLabel>Security scan level</FieldLabel>
                    <Select
                      items={SCAN_LEVEL_ITEMS}
                      value={field.value}
                      onValueChange={(value) => value && field.onChange(value)}
                      disabled={!editable}
                    >
                      <SelectTrigger className="w-full md:w-72">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SCAN_LEVEL_ITEMS.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FieldDescription>
                      {SCAN_LEVEL_INFO[field.value].description}
                      {field.value === 'STANDARD' && project.verificationStatus !== 'VERIFIED'
                        ? ' Until the domain is verified, audits run passive checks only.'
                        : null}
                    </FieldDescription>
                  </Field>
                )}
              />
              <Controller
                control={form.control}
                name="includeExternalLinks"
                render={({ field }) => (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="includeExternalLinks"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={!editable}
                    />
                    <Label htmlFor="includeExternalLinks" className="font-normal">
                      Check external links for broken destinations
                    </Label>
                  </Field>
                )}
              />
              <Controller
                control={form.control}
                name="enableFigmaComparison"
                render={({ field }) => (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="enableFigmaComparison"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={!editable}
                    />
                    <Label htmlFor="enableFigmaComparison" className="font-normal">
                      Compare pages with the designs chosen on the Design tab (part of UI audits)
                    </Label>
                  </Field>
                )}
              />
              <Field data-invalid={errors.maskSelectors ? true : undefined}>
                <FieldLabel htmlFor={masksId}>
                  Regions left out of screenshot comparisons
                </FieldLabel>
                <Textarea
                  id={masksId}
                  rows={3}
                  className="font-mono text-sm"
                  placeholder={'.review-widget\n#promo-bar'}
                  aria-invalid={errors.maskSelectors ? true : undefined}
                  {...form.register('maskSelectors')}
                />
                <FieldDescription>
                  One CSS selector per line, for parts whose look changes by itself. Carousels,
                  videos, countdowns and embeds are left out anyway.
                </FieldDescription>
                {errors.maskSelectors ? (
                  <FieldError>{errors.maskSelectors.message}</FieldError>
                ) : null}
              </Field>
              <Controller
                control={form.control}
                name="enableAiAnalysis"
                render={({ field }) => (
                  <Field orientation="horizontal">
                    <Checkbox
                      id="enableAiAnalysis"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                      disabled={!editable}
                    />
                    <Label htmlFor="enableAiAnalysis" className="font-normal">
                      Use AI to review texts, read visual changes, suggest links and summarize
                      audits (advisory; needs the platform’s AI provider)
                    </Label>
                  </Field>
                )}
              />
              <Controller
                control={form.control}
                name="enableAiUxReview"
                render={({ field }) => (
                  <Field orientation="horizontal" className="pl-6">
                    <Checkbox
                      id="enableAiUxReview"
                      checked={aiOn && field.value}
                      onCheckedChange={field.onChange}
                      disabled={!editable || !aiOn}
                    />
                    <Label htmlFor="enableAiUxReview" className="font-normal">
                      Also let AI review the design of key pages from their screenshots (part of UI
                      audits; uses more of the AI budget)
                    </Label>
                  </Field>
                )}
              />
            </FieldGroup>
          </fieldset>
        </CardContent>
        {editable ? (
          <CardFooter className="justify-end">
            <Button type="submit" disabled={!isDirty || isSubmitting}>
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              Save changes
            </Button>
          </CardFooter>
        ) : null}
      </form>
    </Card>
  );
}

function DangerZone({ project }: { project: ProjectDto }) {
  const router = useRouter();
  const remove = useDeleteProject(project.id);
  const { graceDays } = useActiveOrg().retention;

  async function confirmDelete() {
    try {
      await remove.mutateAsync();
      toast.success(`Deleted ${project.name}. An admin can restore it from Projects.`);
      router.push('/projects');
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Card className="ring-destructive/30">
      <CardHeader>
        <CardTitle>Delete project</CardTitle>
        <CardDescription>
          Closes the project for every member. An admin can restore it for {graceDays} days; then
          its audits, issues, screenshots and reports are erased for good.
        </CardDescription>
      </CardHeader>
      <CardFooter className="justify-end pt-4">
        <AlertDialog>
          <AlertDialogTrigger
            render={
              <Button variant="destructive">
                <Trash2Icon data-icon="inline-start" />
                Delete project
              </Button>
            }
          />
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {project.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Running and scheduled audits stop, and shared report links no longer open. You can
                restore the project for {graceDays} days.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => void confirmDelete()}>
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </CardFooter>
    </Card>
  );
}

export default function ProjectSettingsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { can } = useActiveOrg();
  const project = useProject(projectId);

  if (project.isPending) {
    return <LoadingRows rows={3} />;
  }
  if (project.isError) {
    return <ErrorState error={project.error} onRetry={() => void project.refetch()} />;
  }
  return (
    <div className="space-y-4">
      <SettingsForm key={project.data.updatedAt} project={project.data} editable={can('MEMBER')} />
      <div className="grid gap-4 lg:grid-cols-2">
        <VerificationCard projectId={project.data.id} editable={can('MEMBER')} />
        <StorefrontPasswordCard project={project.data} editable={can('MEMBER')} />
        {project.data.platform === 'SHOPIFY' ? (
          <CrawlerAccessCard project={project.data} editable={can('MEMBER')} />
        ) : null}
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <ScheduleCard
          projectId={project.data.id}
          editable={can('MEMBER') && project.data.status === 'ACTIVE'}
        />
        <NotificationsCard projectId={project.data.id} editable={can('MEMBER')} />
      </div>
      {can('ADMIN') ? <DangerZone project={project.data} /> : null}
    </div>
  );
}

/** The project's default scan level as the form shows it (never active, D-057). */
function defaultScanLevel(project: ProjectDto): (typeof OFFERED_SCAN_LEVELS)[number] {
  return project.configuration.securityScanLevel === 'STANDARD' ? 'STANDARD' : 'PASSIVE';
}
