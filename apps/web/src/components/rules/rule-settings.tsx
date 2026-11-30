'use client';

import type { AuditModule, ProjectRuleDto, RuleOverride, Severity } from '@qa/core';
import { SearchIcon, SlidersHorizontalIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { SeverityBadge } from '@/components/issues/issue-badges';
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
import { FINDING_TYPE_LABELS, SEVERITY_META } from '@/lib/issues';
import { MODULE_INFO } from '@/lib/modules';
import { useActiveOrg } from '@/lib/org-context';

const MODULE_FILTERS = [
  { value: 'ALL', label: 'All modules' },
  { value: 'SEO', label: 'SEO' },
  { value: 'SECURITY', label: 'Security' },
  { value: 'CONTENT', label: 'Content & store data' },
] as const;
const SEVERITY_CHOICES: Severity[] = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'];

const areaOf = (ruleId: string) => {
  const area = ruleId.split('.')[1] ?? 'general';
  return `${area[0]?.toUpperCase()}${area.slice(1).replace(/_/g, ' ')}`;
};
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

/** Text form of an option value, and how to read it back (typed by its default). */
function toText(value: unknown): string {
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value.join('\n');
  }
  return typeof value === 'object' && value !== null
    ? JSON.stringify(value, null, 2)
    : String(value);
}

function fromText(text: string, example: unknown): unknown {
  if (typeof example === 'number') {
    const number = Number(text);
    if (text.trim() === '' || !Number.isFinite(number)) {
      throw new Error('Enter a number');
    }
    return number;
  }
  if (typeof example === 'boolean') {
    return text === 'true';
  }
  if (Array.isArray(example) && example.every((item) => typeof item === 'string')) {
    return text
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return JSON.parse(text);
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
  const [texts, setTexts] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(rule.effectiveOptions ?? {}).map(([key, value]) => [key, toText(value)]),
    ),
  );
  const informational = rule.severity === 'INFO';
  const busy = update.isPending || reset.isPending;

  async function save() {
    let options: Record<string, unknown> | null = null;
    try {
      if (rule.defaultOptions) {
        options = Object.fromEntries(
          Object.entries(rule.defaultOptions).map(([key, example]) => [
            key,
            fromText(texts[key] ?? '', example),
          ]),
        );
      }
    } catch (error) {
      toast.error(`Check the settings: ${errorMessage(error)}`);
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
        <SheetDescription className="font-mono text-xs">{rule.id}</SheetDescription>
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
                items={SEVERITY_CHOICES.map((value) => ({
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
                  {SEVERITY_CHOICES.map((value) => (
                    <SelectItem key={value} value={value}>
                      {SEVERITY_META[value].label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="space-y-1.5">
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
          </div>
        </div>
        {rule.defaultOptions ? (
          <div className="space-y-3">
            <h3 className="font-medium">Settings</h3>
            {Object.entries(rule.defaultOptions).map(([key, example]) => {
              const id = `rule-option-${key}`;
              const multiline = typeof example === 'object' && example !== null;
              return (
                <div key={key} className="space-y-1.5">
                  <Label htmlFor={id}>{humanize(key)}</Label>
                  {typeof example === 'boolean' ? (
                    <Checkbox
                      id={id}
                      checked={texts[key] === 'true'}
                      disabled={!editable}
                      onCheckedChange={(checked) =>
                        setTexts((current) => ({ ...current, [key]: String(checked === true) }))
                      }
                    />
                  ) : multiline ? (
                    <Textarea
                      id={id}
                      rows={
                        Array.isArray(example) && example.every((v) => typeof v === 'string')
                          ? 4
                          : 6
                      }
                      className="font-mono text-xs"
                      value={texts[key] ?? ''}
                      disabled={!editable}
                      onChange={(event) =>
                        setTexts((current) => ({ ...current, [key]: event.target.value }))
                      }
                    />
                  ) : (
                    <Input
                      id={id}
                      inputMode="decimal"
                      value={texts[key] ?? ''}
                      disabled={!editable}
                      onChange={(event) =>
                        setTexts((current) => ({ ...current, [key]: event.target.value }))
                      }
                    />
                  )}
                  <p className="text-xs text-muted-foreground">
                    Default: {toText(example) || '(empty)'}
                    {Array.isArray(example) && example.every((v) => typeof v === 'string')
                      ? ' · one value per line'
                      : ''}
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
        <SheetContent className="w-full overflow-y-auto data-[side=right]:sm:max-w-lg">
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
