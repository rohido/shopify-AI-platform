import { AlertTriangleIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { FieldGroup } from '@/components/ui/field';
import { Spinner } from '@/components/ui/spinner';

/** The card around every form for people who aren't signed in. */
export function AuthFormCard({
  title,
  description,
  error,
  submitLabel,
  isSubmitting,
  onSubmit,
  footer,
  children,
}: {
  title: string;
  description: string;
  /** What went wrong, when no single field is to blame. */
  error: string | null;
  submitLabel: string;
  isSubmitting: boolean;
  onSubmit: (event: React.FormEvent) => Promise<void>;
  footer: React.ReactNode;
  /** The fields. */
  children: React.ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={(event) => void onSubmit(event)} noValidate>
          <FieldGroup>
            {error ? (
              <Alert variant="destructive">
                <AlertTriangleIcon />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            {children}
            <Button type="submit" disabled={isSubmitting} className="w-full">
              {isSubmitting ? <Spinner data-icon="inline-start" /> : null}
              {submitLabel}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="justify-center text-sm text-muted-foreground">{footer}</CardFooter>
    </Card>
  );
}
