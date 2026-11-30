import type { FieldValues, Path, UseFormSetError } from 'react-hook-form';
import { toast } from 'sonner';
import { isApiError } from './api/client';

/**
 * Shows server validation errors next to their fields; anything else becomes a form-level error
 * (returned) or a toast when there is nowhere better to show it.
 */
export function applyServerErrors<T extends FieldValues>(
  error: unknown,
  setError: UseFormSetError<T>,
  fields: readonly Path<T>[],
): string | null {
  if (!isApiError(error)) {
    toast.error('Network error. Check your connection and try again.');
    return null;
  }
  let unmatched = false;
  for (const detail of error.details) {
    if ((fields as readonly string[]).includes(detail.path)) {
      setError(detail.path as Path<T>, { type: 'server', message: detail.message });
    } else {
      unmatched = true;
    }
  }
  return error.details.length === 0 || unmatched ? error.message : null;
}

export function errorMessage(error: unknown): string {
  return isApiError(error) ? error.message : 'Something went wrong. Please try again.';
}
