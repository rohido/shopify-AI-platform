import { TextField } from '@/components/common/text-field';

/** Where a password is chosen: says what is asked of it, and lets password managers offer one. */
export function NewPasswordField(
  props: Omit<React.ComponentProps<typeof TextField>, 'type' | 'autoComplete' | 'description'>,
) {
  return (
    <TextField
      type="password"
      autoComplete="new-password"
      description="At least 10 characters. A short phrase works well."
      {...props}
    />
  );
}
