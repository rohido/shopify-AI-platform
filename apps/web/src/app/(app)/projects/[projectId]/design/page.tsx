'use client';

import { FileImageIcon } from 'lucide-react';
import { useParams } from 'next/navigation';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { AddFigmaFileCard } from '@/components/design/add-figma-file-card';
import { DesignReferencesCard } from '@/components/design/design-references-card';
import { FigmaConnectionCard } from '@/components/design/figma-connection-card';
import { FigmaFileCard } from '@/components/design/figma-file-card';
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { useProjectDesign } from '@/lib/api/design';
import { useActiveOrg } from '@/lib/org-context';

/** The designs the store is compared with: what goes with which page, and where it comes from. */
export default function ProjectDesignPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const { can } = useActiveOrg();
  const design = useProjectDesign(projectId);

  if (design.isPending) {
    return <LoadingRows rows={4} />;
  }
  if (design.isError) {
    return <ErrorState error={design.error} onRetry={() => void design.refetch()} />;
  }
  const { connection, files, references, maxSelectedFrames } = design.data;
  const connected = connection?.status === 'ACTIVE';
  const isNew = files.length === 0 && references.length === 0;
  const places = (
    <DesignReferencesCard projectId={projectId} design={design.data} editable={can('MEMBER')} />
  );

  return (
    <div className="space-y-4">
      {/* It starts with a design file: until there is one, the way to add it comes first. */}
      {isNew ? null : places}
      <FigmaConnectionCard connection={connection} editable={can('ADMIN')} />
      {connection && can('ADMIN') ? (
        <AddFigmaFileCard projectId={projectId} disabled={!connected} />
      ) : null}
      {files.map((file) => (
        <FigmaFileCard
          key={file.id}
          projectId={projectId}
          file={file}
          maxSelected={maxSelectedFrames}
          canChoose={can('MEMBER')}
          canRemove={can('ADMIN')}
        />
      ))}
      {isNew ? places : null}
      {connection && files.length === 0 && !can('ADMIN') ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FileImageIcon />
            </EmptyMedia>
            <EmptyTitle>No design files yet</EmptyTitle>
            <EmptyDescription>
              An admin adds the Figma file with the store’s screens; its frames show up here to
              choose from.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
    </div>
  );
}
