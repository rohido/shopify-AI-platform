'use client';

import {
  COLLECTION_CONDITION_FIELDS,
  COLLECTION_EXPECTATION_CHECK_LABELS,
  COLLECTION_EXPECTATION_CHECKS,
  CONDITION_FIELD_LABELS,
  CONDITION_RELATION_LABELS,
  type CollectionConditionField,
  type CollectionExpectation,
  type CollectionExpectationCheck,
  type ConditionRelation,
  type ExpectationCondition,
  relationsFor,
  relationTakesValue,
} from '@qa/core';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useStoreList } from '@/lib/api/store';

/**
 * Editor for collection membership expectations (P8-06): which collection, whether it should
 * hold every matching product, only matching products or both, and the conditions — worded like
 * the store admin's automated collections.
 */

type ConditionDraft = ExpectationCondition & { key: string };
type ExpectationDraft = Omit<CollectionExpectation, 'conditions'> & {
  key: string;
  conditions: ConditionDraft[];
};

const MAX_EXPECTATIONS = 100;
const MAX_CONDITIONS = 20;

const newKey = () => crypto.randomUUID();
const newCondition = (): ConditionDraft => ({
  key: newKey(),
  field: 'PRODUCT_TYPE',
  relation: 'EQUALS',
  value: '',
});
const newExpectation = (): ExpectationDraft => ({
  key: newKey(),
  collection: '',
  check: 'EXACT',
  match: 'ALL',
  conditions: [newCondition()],
});

const toDrafts = (value: readonly CollectionExpectation[]): ExpectationDraft[] =>
  value.map((expectation) => ({
    ...expectation,
    key: newKey(),
    conditions: expectation.conditions.map((condition) => ({ ...condition, key: newKey() })),
  }));

const fromDrafts = (drafts: readonly ExpectationDraft[]): CollectionExpectation[] =>
  drafts.map(({ key: _key, conditions, ...expectation }) => ({
    ...expectation,
    conditions: conditions.map(({ key: _conditionKey, ...condition }) => condition),
  }));

const CHECK_ITEMS = COLLECTION_EXPECTATION_CHECKS.map((value) => ({
  value,
  label: COLLECTION_EXPECTATION_CHECK_LABELS[value],
}));
const MATCH_ITEMS = [
  { value: 'ALL', label: 'all conditions' },
  { value: 'ANY', label: 'any condition' },
];
const FIELD_ITEMS = COLLECTION_CONDITION_FIELDS.map((value) => ({
  value,
  label: CONDITION_FIELD_LABELS[value],
}));

function SimpleSelect<Value extends string>({
  label,
  items,
  value,
  disabled,
  onChange,
}: {
  label: string;
  items: readonly { value: Value; label: string }[];
  value: Value;
  disabled: boolean;
  onChange: (value: Value) => void;
}) {
  return (
    <Select
      items={[...items]}
      value={value}
      disabled={disabled}
      onValueChange={(next) => next && onChange(next as Value)}
    >
      <SelectTrigger className="w-full" aria-label={label}>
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
  );
}

function ConditionRow({
  condition,
  position,
  removable,
  disabled,
  onChange,
  onRemove,
}: {
  condition: ConditionDraft;
  position: string;
  removable: boolean;
  disabled: boolean;
  onChange: (next: ConditionDraft) => void;
  onRemove: () => void;
}) {
  const relations = relationsFor(condition.field).map((value) => ({
    value,
    label: CONDITION_RELATION_LABELS[value] ?? value,
  }));
  const takesValue = relationTakesValue(condition.relation);
  return (
    <div className="grid items-center gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
      <SimpleSelect
        label={`${position}: field`}
        items={FIELD_ITEMS}
        value={condition.field}
        disabled={disabled}
        onChange={(field: CollectionConditionField) => {
          // Keep the relation when the new field allows it (text ↔ number fields differ).
          const relation = relationsFor(field).includes(condition.relation)
            ? condition.relation
            : (relationsFor(field)[0] as ConditionRelation);
          onChange({ ...condition, field, relation });
        }}
      />
      <SimpleSelect
        label={`${position}: relation`}
        items={relations}
        value={condition.relation}
        disabled={disabled}
        onChange={(relation: ConditionRelation) =>
          onChange({
            ...condition,
            relation,
            value: relationTakesValue(relation) ? condition.value : '',
          })
        }
      />
      <Input
        aria-label={`${position}: value`}
        value={condition.value}
        placeholder={takesValue ? 'Value' : 'No value needed'}
        disabled={disabled || !takesValue}
        onChange={(event) => onChange({ ...condition, value: event.target.value })}
      />
      <Button
        variant="ghost"
        size="icon"
        aria-label={`Remove ${position.toLowerCase()}`}
        disabled={disabled || !removable}
        onClick={onRemove}
      >
        <Trash2Icon />
      </Button>
    </div>
  );
}

export function CollectionExpectationsEditor({
  projectId,
  initial,
  disabled,
  onChange,
}: {
  projectId: string;
  initial: readonly CollectionExpectation[];
  disabled: boolean;
  onChange: (next: CollectionExpectation[]) => void;
}) {
  const listId = useId();
  // Handle suggestions; any handle can still be typed (large stores have more collections).
  const collections = useStoreList(projectId, 'collections', { page: 1, pageSize: 100 });
  const [drafts, setDrafts] = useState(() => toDrafts(initial));

  const commit = (next: ExpectationDraft[]) => {
    setDrafts(next);
    onChange(fromDrafts(next));
  };
  const updateAt = (index: number, next: ExpectationDraft) =>
    commit(drafts.map((draft, at) => (at === index ? next : draft)));

  return (
    <div className="space-y-3">
      <datalist id={listId}>
        {collections.data?.items.map((collection) => (
          <option key={collection.id} value={collection.handle}>
            {collection.title}
          </option>
        ))}
      </datalist>
      {drafts.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          No expectations yet. Add one to check what a collection holds, for example “shirts” holds
          every product whose type is Shirt.
        </p>
      ) : null}
      {drafts.map((draft, index) => {
        const name = `Expectation ${index + 1}`;
        const collectionId = `${listId}-collection-${draft.key}`;
        return (
          <fieldset key={draft.key} className="min-w-0 space-y-3 rounded-md border p-3">
            <legend className="px-1 text-xs font-medium">{name}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={collectionId}>Collection handle</Label>
                <Input
                  id={collectionId}
                  list={listId}
                  value={draft.collection}
                  placeholder="e.g. shirts"
                  disabled={disabled}
                  onChange={(event) =>
                    updateAt(index, { ...draft, collection: event.target.value })
                  }
                />
              </div>
              <div className="space-y-1.5">
                <span className="text-sm font-medium">Should hold</span>
                <SimpleSelect
                  label={`${name}: should hold`}
                  items={CHECK_ITEMS}
                  value={draft.check}
                  disabled={disabled}
                  onChange={(check: CollectionExpectationCheck) =>
                    updateAt(index, { ...draft, check })
                  }
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm">Products must match</span>
              <div className="w-40">
                <SimpleSelect
                  label={`${name}: products must match`}
                  items={MATCH_ITEMS}
                  value={draft.match}
                  disabled={disabled}
                  onChange={(match: string) =>
                    updateAt(index, { ...draft, match: match === 'ANY' ? 'ANY' : 'ALL' })
                  }
                />
              </div>
            </div>
            <div className="space-y-2">
              {draft.conditions.map((condition, at) => (
                <ConditionRow
                  key={condition.key}
                  condition={condition}
                  position={`${name}, condition ${at + 1}`}
                  removable={draft.conditions.length > 1}
                  disabled={disabled}
                  onChange={(next) =>
                    updateAt(index, {
                      ...draft,
                      conditions: draft.conditions.map((entry, i) => (i === at ? next : entry)),
                    })
                  }
                  onRemove={() =>
                    updateAt(index, {
                      ...draft,
                      conditions: draft.conditions.filter((_, i) => i !== at),
                    })
                  }
                />
              ))}
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={disabled || draft.conditions.length >= MAX_CONDITIONS}
                onClick={() =>
                  updateAt(index, { ...draft, conditions: [...draft.conditions, newCondition()] })
                }
              >
                <PlusIcon />
                Add condition
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => commit(drafts.filter((_, at) => at !== index))}
              >
                <Trash2Icon />
                Remove expectation
              </Button>
            </div>
          </fieldset>
        );
      })}
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || drafts.length >= MAX_EXPECTATIONS}
        onClick={() => commit([...drafts, newExpectation()])}
      >
        <PlusIcon />
        Add expectation
      </Button>
    </div>
  );
}
