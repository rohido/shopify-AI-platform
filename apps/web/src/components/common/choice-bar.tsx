import { cn } from '@/lib/utils';

/** A few options next to each other, one of them in use. */
export function ChoiceBar<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  /** What is chosen here, for screen readers. */
  label: string;
  options: readonly (readonly [value: T, label: string])[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <fieldset
      aria-label={label}
      className="inline-flex rounded-md text-sm ring-1 ring-foreground/15"
    >
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          aria-pressed={option === value}
          onClick={() => onChange(option)}
          className={cn(
            'px-3 py-1.5 first:rounded-l-md last:rounded-r-md',
            option === value ? 'bg-foreground text-background' : 'hover:bg-muted',
          )}
        >
          {text}
        </button>
      ))}
    </fieldset>
  );
}
