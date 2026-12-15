'use client';

import {
  AUDIT_MODULES,
  type AuditModule,
  type CollectionExpectation,
  collectionExpectationsSchema,
  type ProjectRuleDto,
  type RuleOptionEditor,
  type RuleOverride,
  type Severity,
} from '@qa/core';
import { cn } from 'cn';
import { SearchIcon, SlidersHorizontalIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { AdviceBadge, SeverityBadge } from '@/components/issues/issue-badges';
import { CollectionExpectationsEditor } from '@/components/rules/collection-expectations-editor';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { useProjectRules, useResetRule, useUpdateRule } from '@/lib/api/rules';
import { errorMessage } from '@/lib/forms';
import { areaLabel, FINDING_TYPE_LABELS, SEVERITY_META } from '@/lib/issues';
import { MODULE_INFO } from '@/lib/modules';
import { useActiveOrg } from '@/lib/org-context';

const MODULE_FILTERS: { value: 'ALL' | AuditModule; label: string }[] = [
  { value: 'ALL', label: 'All modules' },
  ...AUDIT_MODULES.map((value) => ({ value, label: MODULE_INFO[value].label })),
];
const SEVERITY_CHOICES: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];
/** AI advice can't be critical (P12-04). */
const severityChoices = (rule: ProjectRuleDto) =>
  rule.advisory ? SEVERITY_CHOICES.filter((value) => value !== 'CRITICAL') : SEVERITY_CHOICES;

const areaOf = (ruleId: string) => areaLabel(ruleId.split('.')[1] ?? 'general');
const humanize = (key: string) =>
  key.replace(/([A-Z])/g, ' $1').replace(/^./, (first) => first.toUpperCase());

/** Only what differs from the catalogue defaults is stored as the project's override. */
function diffOverride(
  rule: ProjectRuleDto,
  next: Required<Omit<RuleOverride, 'options'>> & {
    options: Record<string, unknown> | null;
  },
): RuleOverride {
  return {
    ...(next.enabled !== rule.defaultEnabled ? { enabled: next.enabled } : {}),
    ...(next.severity !== rule.severity ? { severity: next.severity } : {}),
    ...(next.weight !== rule.weight ? { weight: next.weight } : {}),
    ...(next.options && JSON.stringify(next.options) !== JSON.stringify(rule.defaultOptions)
      ? { options: next.options }
      : {}),
  };
}

/** How a tunable is edited: from the catalogue, or guessed from its default for older APIs. */
function editorOf(rule: ProjectRuleDto, key: string, example: unknown): RuleOptionEditor {
  const editor = rule.optionEditors?.[key];
  if (editor) {
    return editor;
  }
  if (typeof example === 'number') {
    return 'number';
  }
  if (typeof example === 'boolean') {
    return 'boolean';
  }
  if (Array.isArray(example) && example.length > 0 && example.every((v) => typeof v === 'string')) {
    return 'list';
  }
  return typeof example === 'object' && example !== null ? 'json' : 'text';
}

/** A setting the user has to correct; its message is shown as is. */
class SettingsError extends Error {}

/** Dedicated editors keep structured values; the others edit text. */
const isStructured = (editor: RuleOptionEditor) => editor === 'collection-expectations';

const hasStructuredEditor = (rule: ProjectRuleDto) =>
  Object.values(rule.optionEditors ?? {}).some(isStructured);

/** Text form of an option value, and how to read it back. */
function toText(value: unknown, editor: RuleOptionEditor): string {
  if (editor === 'list' && Array.isArray(value)) {
    return value.join('\n');
  }
  return editor === 'json' ? JSON.stringify(value, null, 2) : String(value);
}

function fromText(text: string, editor: RuleOptionEditor): unknown {
  switch (editor) {
    case 'number': {
      const number = Number(text);
      if (text.trim() === '' || !Number.isFinite(number)) {
        throw new SettingsError('Enter a number');
      }
      return number;
    }
    case 'boolean':
      return text === 'true';
    case 'list':
      return text
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
    case 'json':
      try {
        return JSON.parse(text);
      } catch {
        throw new SettingsError('Enter valid JSON');
      }
    default:
      return text;
  }
}

/** “Expectation 2, condition 1 · value: Enter a value”. */
function expectationsError(value: unknown): string | null {
  const parsed = collectionExpectationsSchema.safeParse(value);
  const issue = parsed.error?.issues[0];
  if (!issue) {
    return null;
  }
  const [expectation, field, condition, part] = issue.path;
  const where = [
    typeof expectation === 'number' ? `Expectation ${expectation + 1}` : null,
    field === 'conditions' && typeof condition === 'number' ? `condition ${condition + 1}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  const what = typeof part === 'string' ? part : typeof field === 'string' ? field : '';
  return `${where}${what ? ` · ${what}` : ''}: ${issue.message}`;
}

function RuleEditor({
  projectId,
  rule,
  editable,
  onClose,
}: {
  projectId: string;
  rule: ProjectRuleDto;
  editable: boolean;
  onClose: () => void;
}) {
  const update = useUpdateRule(projectId);
  const reset = useResetRule(projectId);
  const [enabled, setEnabled] = useState(rule.enabled);
  const [severity, setSeverity] = useState<Severity>(rule.effectiveSeverity);
  const [weight, setWeight] = useState(String(rule.effectiveWeight));
  const editors = Object.fromEntries(
    Object.entries(rule.defaultOptions ?? {}).map(([key, example]) => [
      key,
      editorOf(rule, key, example),
    ]),
  );
  const effective = Object.entries(rule.effectiveOptions ?? {});
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      effective
        .filter(([key]) => !isStructured(editors[key] ?? 'text'))
        .map(([key, value]) => [key, toText(value, editors[key] ?? 'text')]),
    ),
  );
  const [structured, setStructured] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(effective.filter(([key]) => isStructured(editors[key] ?? 'text'))),
  );
  const informational = rule.severity === 'INFO';
  const busy = update.isPending || reset.isPending;

  async function save() {
    let options: Record<string, unknown> | null = null;
    try {
      if (rule.defaultOptions) {
        options = Object.fromEntries(
          Object.keys(rule.defaultOptions).map((key) => {
            const editor = editors[key] ?? 'text';
            if (!isStructured(editor)) {
              return [key, fromText(texts[key] ?? '', editor)];
            }
            const problem = expectationsError(structured[key]);
            if (problem) {
              throw new SettingsError(problem);
            }
            return [key, structured[key]];
          }),
        );
      }
    } catch (error) {
      toast.error(
        `Check the settings: ${error instanceof SettingsError ? error.message : errorMessage(error)}`,
      );
      return;
    }
    const override = diffOverride(rule, {
      enabled,
      severity: informational ? rule.severity : severity,
      weight: Number(weight),
      options,
    });
    try {
      await update.mutateAsync({ ruleId: rule.id, override });
      toast.success('Rule settings saved — they apply from the next audit');
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  async function restoreDefaults() {
    try {
      await reset.mutateAsync(rule.id);
      toast.success('Defaults restored');
      onClose();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <>
      <SheetHeader>
        <SheetTitle className="pr-6">{rule.title}</SheetTitle>
        <SheetDescription className="font-mono text-xs break-all">{rule.id}</SheetDescription>
      </SheetHeader>
      <div className="space-y-5 px-4 text-sm">
        <p className="text-muted-foreground">{rule.description}</p>
        <div className="flex items-center gap-2">
          <Checkbox
            id="rule-enabled"
            checked={enabled}
            disabled={!editable}
            onCheckedChange={(checked) => setEnabled(checked === true)}
          />
          <Label htmlFor="rule-enabled">Run this check</Label>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Severity</Label>
            {informational ? (
              <p className="text-muted-foreground">Informational — always reported as INFO</p>
            ) : (
              <Select
                items={severityChoices(rule).map((value) => ({
                  value,
                  label: SEVERITY_META[value].label,
                }))}
                value={severity}
                disabled={!editable}
                onValueChange={(value) => value && setSeverity(value as Severity)}
              >
                <SelectTrigger className="w-full" aria-label="Severity">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {severityChoices(rule).map((value) => (
                    <SelectItem key={value} value={value}>
                      {SEVERITY_META[value].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="space-y-1.5">
            {rule.advisory ? (
              <>
                <Label>Weight in score</Label>
                <p className="text-muted-foreground">None — AI advice never counts</p>
              </>
            ) : (
              <>
                <Label htmlFor="rule-weight">Weight in score (0–10)</Label>
                <Input
                  id="rule-weight"
                  type="number"
                  min={0}
                  max={10}
                  step={0.5}
                  value={weight}
                  disabled={!editable}
                  onChange={(event) => setWeight(event.target.value)}
                />
              </>
            )}
          </div>
        </div>
        {rule.defaultOptions ? (
          <div className="space-y-3">
            <h3 className="font-medium">Settings</h3>
            {Object.entries(rule.defaultOptions).map(([key, example]) => {
              const id = `rule-option-${key}`;
              const editor = editors[key] ?? 'text';
              const setText = (value: string) =>
                setTexts((current) => ({ ...current, [key]: value }));
              if (editor === 'collection-expectations') {
                return (
                  <div key={key} className="space-y-1.5">
                    <h4 className="text-sm font-medium">{humanize(key)}</h4>
                    <CollectionExpectationsEditor
                      projectId={projectId}
                      initial={(structured[key] as CollectionExpectation[] | undefined) ?? []}
                      disabled={!editable}
                      onChange={(next) => setStructured((current) => ({ ...current, [key]: next }))}
                    />
                  </div>
                );
              }
              return (
                <div key={key} className="space-y-1.5">
                  <Label htmlFor={id}>{humanize(key)}</Label>
                  {editor === 'boolean' ? (
                    <Checkbox
                      id={id}
                      checked={texts[key] === 'true'}
                      disabled={!editable}
                      onCheckedChange={(checked) => setText(String(checked === true))}
                    />
                  ) : editor === 'list' || editor === 'json' ? (
                    <Textarea
                      id={id}
                      rows={editor === 'list' ? 4 : 6}
                      className="font-mono text-xs"
                      value={texts[key] ?? ''}
                      disabled={!editable}
                      onChange={(event) => setText(event.target.value)}
                    />
                  ) : (
                    <Input
                      id={id}
                      inputMode={editor === 'number' ? 'decimal' : 'text'}
                      value={texts[key] ?? ''}
                      disabled={!editable}
                      onChange={(event) => setText(event.target.value)}
                    />
                  )}
                  <p className="text-xs text-muted-foreground">
                    Default: {toText(example, editor) || '(empty)'}
                    {editor === 'list' ? ' · one value per line' : ''}
                  </p>
                </div>
              );
            })}
          </div>
        ) : null}
        <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
          {rule.recommendation}
        </p>
      </div>
      {editable ? (
        <SheetFooter className="flex-row justify-between">
          <Button
            variant="ghost"
            disabled={busy || rule.override === null}
            onClick={restoreDefaults}
          >
            Restore defaults
          </Button>
          <Button disabled={busy} onClick={save}>
            Save
          </Button>
        </SheetFooter>
      ) : null}
    </>
  );
}

/**
 * Per-project rule settings (P4-01): turn checks on or off, re-rank their severity and weight,
 * and tune thresholds such as minimum description words. Changes apply from the next audit.
 */
export function RuleSettings({ projectId }: { projectId: string }) {
  const rules = useProjectRules(projectId);
  const update = useUpdateRule(projectId);
  const { can } = useActiveOrg();
  const editable = can('MEMBER');
  const [module, setModule] = useState<(typeof MODULE_FILTERS)[number]['value']>('ALL');
  const [search, setSearch] = useState('');
  const [changedOnly, setChangedOnly] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  if (rules.isPending) {
    return <LoadingRows rows={8} />;
  }
  if (rules.isError) {
    return <ErrorState error={rules.error} onRetry={() => void rules.refetch()} />;
  }
  const needle = search.trim().toLowerCase();
  const visible = rules.data.filter(
    (rule) =>
      (module === 'ALL' || rule.module === module) &&
      (!changedOnly || rule.override !== null) &&
      (needle === '' ||
        rule.title.toLowerCase().includes(needle) ||
        rule.id.includes(needle) ||
        rule.description.toLowerCase().includes(needle)),
  );
  const groups = new Map<string, ProjectRuleDto[]>();
  for (const rule of visible) {
    const key = `${MODULE_INFO[rule.module as AuditModule].label} · ${areaOf(rule.id)}`;
    groups.set(key, [...(groups.get(key) ?? []), rule]);
  }
  const open = rules.data.find((rule) => rule.id === openId) ?? null;

  const toggle = (rule: ProjectRuleDto, checked: boolean) => {
    const { enabled: _enabled, ...rest } = rule.override ?? {};
    const override = checked === rule.defaultEnabled ? rest : { ...rest, enabled: checked };
    update.mutate(
      { ruleId: rule.id, override },
      {
        onSuccess: () => toast.success(`${rule.title}: ${checked ? 'on' : 'off'}`),
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative w-full sm:w-72">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            aria-label="Search rules"
            placeholder="Search checks"
            className="pl-8"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <Select
          items={MODULE_FILTERS}
          value={module}
          onValueChange={(value) => value && setModule(value)}
        >
          <SelectTrigger className="w-full sm:w-52" aria-label="Module">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MODULE_FILTERS.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <Checkbox
            id="changed-only"
            checked={changedOnly}
            onCheckedChange={(checked) => setChangedOnly(checked === true)}
          />
          <Label htmlFor="changed-only">Changed only</Label>
        </div>
        <span className="text-sm text-muted-foreground sm:ml-auto">
          {visible.length} of {rules.data.length} checks
        </span>
      </div>

      {groups.size === 0 ? (
        <p className="text-sm text-muted-foreground">No checks match these filters.</p>
      ) : (
        [...groups].map(([group, items]) => (
          <section key={group} className="rounded-xl ring-1 ring-foreground/10">
            <h2 className="border-b px-4 py-2 text-sm font-medium">{group}</h2>
            <ul className="divide-y">
              {items.map((rule) => (
                <li key={rule.id} className="flex items-start gap-3 px-4 py-3">
                  <Checkbox
                    className="mt-0.5"
                    checked={rule.enabled}
                    disabled={!editable || update.isPending}
                    aria-label={`Run “${rule.title}”`}
                    onCheckedChange={(checked) => toggle(rule, checked === true)}
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`font-medium ${rule.enabled ? '' : 'text-muted-foreground'}`}
                      >
                        {rule.title}
                      </span>
                      <SeverityBadge severity={rule.effectiveSeverity} />
                      <Badge variant="outline">{FINDING_TYPE_LABELS[rule.findingType]}</Badge>
                      {rule.advisory ? <AdviceBadge /> : null}
                      {rule.defaultEnabled ? null : <Badge variant="secondary">Opt-in</Badge>}
                      {rule.override ? <Badge variant="secondary">Customised</Badge> : null}
                    </div>
                    <p className="line-clamp-2 text-sm text-muted-foreground">{rule.description}</p>
                    <p className="font-mono text-xs text-muted-foreground">{rule.id}</p>
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Settings for “${rule.title}”`}
                    onClick={() => setOpenId(rule.id)}
                  >
                    <SlidersHorizontalIcon />
                    <span className="hidden sm:inline">Settings</span>
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}

      <Sheet open={open !== null} onOpenChange={(next) => !next && setOpenId(null)}>
        <SheetContent
          className={cn(
            'w-full overflow-y-auto data-[side=right]:sm:max-w-lg',
            open && hasStructuredEditor(open) && 'data-[side=right]:sm:max-w-2xl',
          )}
        >
          {open ? (
            <RuleEditor
              key={open.id}
              projectId={projectId}
              rule={open}
              editable={editable}
              onClose={() => setOpenId(null)}
            />
          ) : null}
        </SheetContent>
      </Sheet>
    </div>
  );
}
