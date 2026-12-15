import { ShieldCheckIcon } from 'lucide-react';
import { PrivacyLink } from '@/components/common/privacy-link';
import { APP_NAME, APP_TAGLINE } from '@/lib/brand';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col items-center justify-center gap-6 bg-muted/40 p-4 md:p-10">
      <div className="flex items-center gap-2 font-medium">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <ShieldCheckIcon className="size-4" />
        </span>
        <span className="font-heading text-lg">{APP_NAME}</span>
      </div>
      <div className="w-full max-w-sm">{children}</div>
      <p className="text-center text-xs text-muted-foreground">{APP_TAGLINE}</p>
      <PrivacyLink />
    </div>
  );
}
