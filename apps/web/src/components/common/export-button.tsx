'use client';

import { DownloadIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { downloadUrl } from '@/lib/api/exports';
import { useActiveOrg } from '@/lib/org-context';

/** CSV download of an API export (streamed by the server; the org rides in the query). */
export function ExportButton({
  path,
  params,
  label = 'Export CSV',
}: {
  path: string;
  params?: Record<string, string | number | undefined>;
  label?: string;
}) {
  const { orgId } = useActiveOrg();
  return (
    <Button
      variant="outline"
      size="sm"
      nativeButton={false}
      render={<a href={downloadUrl(path, orgId, params)} download />}
    >
      <DownloadIcon data-icon="inline-start" />
      {label}
    </Button>
  );
}
