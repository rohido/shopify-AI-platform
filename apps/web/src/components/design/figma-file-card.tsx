'use client';

import type { FigmaFileDto, FigmaFileStatus, FigmaFrameDto } from '@qa/core';
import { AlertTriangleIcon, ExternalLinkIcon, RefreshCwIcon, Trash2Icon } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Spinner } from '@/components/ui/spinner';
import {
  frameImageUrl,
  useRemoveFigmaFile,
  useSelectFigmaFrames,
  useSyncFigmaFile,
} from '@/lib/api/design';
import { formatDateTime, formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';

const STATUS: Record<
  FigmaFileStatus,
  { label: string; variant: 'secondary' | 'outline' | 'destructive' }
> = {
  PENDING: { label: 'Waiting to be read', variant: 'outline' },
  SYNCING: { label: 'Reading from Figma', variant: 'outline' },
  READY: { label: 'Up to date', variant: 'secondary' },
  FAILED: { label: 'Read failed', variant: 'destructive' },
};

/** Frames grouped by their page, in the order the API gives them. */
function byPage(frames: readonly FigmaFrameDto[]): [string, FigmaFrameDto[]][] {
  const pages = new Map<string, FigmaFrameDto[]>();
  for (const frame of frames) {
    pages.set(frame.page, [...(pages.get(frame.page) ?? []), frame]);
  }
  return [...pages];
}

/** One design file: its state, and the frames to compare the store with (P10-01). */
export function FigmaFileCard({
  projectId,
  file,
  maxSelected,
  canChoose,
  canRemove,
}: {
  projectId: string;
  file: FigmaFileDto;
  maxSelected: number;
  canChoose: boolean;
  canRemove: boolean;
}) {
  const { orgId } = useActiveOrg();
  const sync = useSyncFigmaFile(projectId);
  const select = useSelectFigmaFrames(projectId);
  const remove = useRemoveFigmaFile(projectId);
  const saved = useMemo(
    () => new Set(file.frames.filter((frame) => frame.selected).map((frame) => frame.id)),
    [file.frames],
  );
  const [chosen, setChosen] = useState(saved);
  useEffect(() => setChosen(saved), [saved]);
  const changed = chosen.size !== saved.size || [...chosen].some((id) => !saved.has(id));
  const reading = file.status === 'PENDING' || file.status === 'SYNCING';
  const limited = file.retryAt !== null && new Date(file.retryAt) > new Date();
  const status = STATUS[file.status];

  function toggle(id: string, on: boolean) {
    const next = new Set(chosen);
    if (on) {
      next.add(id);
    } else {
      next.delete(id);
    }
    setChosen(next);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <a
            href={file.link}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-w-0 items-center gap-1 break-all underline-offset-4 hover:underline"
          >
            {file.name}
            <ExternalLinkIcon className="size-3 shrink-0" />
          </a>
          <Badge variant={status.variant}>
            {reading ? <Spinner data-icon="inline-start" /> : null}
            {status.label}
          </Badge>
        </CardTitle>
        <CardDescription>
          {file.frames.length} frames
          {file.syncedAt ? ` · read ${formatRelative(file.syncedAt)}` : ''}
          {saved.size > 0 ? ` · ${saved.size} chosen for comparison` : ''}
        </CardDescription>
        {canChoose || canRemove ? (
          <CardAction className="flex gap-1">
            {canChoose ? (
              <Button
                variant="ghost"
                size="sm"
                disabled={reading || limited || sync.isPending}
                onClick={() =>
                  sync.mutate(file.id, {
                    onSuccess: () => toast.success('Reading the file again'),
                    onError: (failure) => toast.error(errorMessage(failure)),
                  })
                }
              >
                <RefreshCwIcon data-icon="inline-start" />
                Read again
              </Button>
            ) : null}
            {canRemove ? (
              <AlertDialog>
                <AlertDialogTrigger
                  render={
                    <Button variant="ghost" size="sm" aria-label={`Remove ${file.name}`}>
                      <Trash2Icon />
                    </Button>
                  }
                />
                <AlertDialogContent>
                  <AlertDialogHeader>
                    <AlertDialogTitle>Remove {file.name}?</AlertDialogTitle>
                    <AlertDialogDescription>
                      Its frames and their renders are deleted from this project. The file in Figma
                      stays as it is.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                      variant="destructive"
                      onClick={() =>
                        // The card goes with the file: callbacks given to mutate() would be skipped.
                        void remove.mutateAsync(file.id).then(
                          () => toast.success('Design file removed'),
                          (failure: unknown) => toast.error(errorMessage(failure)),
                        )
                      }
                    >
                      Remove
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            ) : null}
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="space-y-4">
        {file.error ? (
          <Alert variant={file.status === 'FAILED' ? 'destructive' : 'default'}>
            <AlertTriangleIcon />
            <AlertDescription>
              {file.error}
              {limited && file.retryAt
                ? ` Figma lets the next read through ${formatDateTime(file.retryAt)}.`
                : ''}
            </AlertDescription>
          </Alert>
        ) : null}
        {file.frames.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {reading
              ? 'Reading the file’s frames…'
              : 'No frames found. Screens are the top-level frames of each page (sections included).'}
          </p>
        ) : (
          <fieldset className="space-y-4">
            <legend className="sr-only">Frames to compare with the store</legend>
            {byPage(file.frames).map(([page, frames]) => (
              <section key={page} className="space-y-2">
                <h3 className="text-sm font-medium">{page}</h3>
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
                  {frames.map((frame) => (
                    <FrameOption
                      key={frame.id}
                      frame={frame}
                      checked={chosen.has(frame.id)}
                      disabled={!canChoose}
                      onChange={(on) => toggle(frame.id, on)}
                      thumbnail={
                        frame.image ? frameImageUrl(orgId, projectId, frame.id, 'thumb') : null
                      }
                    />
                  ))}
                </div>
              </section>
            ))}
          </fieldset>
        )}
      </CardContent>
      {canChoose && file.frames.length > 0 ? (
        <CardFooter className="flex-wrap justify-between gap-2 pt-4">
          <span
            className={
              chosen.size > maxSelected
                ? 'text-sm text-destructive'
                : 'text-sm text-muted-foreground'
            }
          >
            {chosen.size} of at most {maxSelected} chosen. Chosen frames are rendered and kept for
            comparison.
          </span>
          <div className="flex gap-2">
            {changed ? (
              <Button variant="outline" onClick={() => setChosen(saved)}>
                Reset
              </Button>
            ) : null}
            <Button
              disabled={!changed || select.isPending || chosen.size > maxSelected}
              onClick={() =>
                select.mutate(
                  { fileId: file.id, frameIds: [...chosen] },
                  {
                    onSuccess: () => toast.success('Choice saved'),
                    onError: (failure) => toast.error(errorMessage(failure)),
                  },
                )
              }
            >
              {select.isPending ? <Spinner data-icon="inline-start" /> : null}
              Save choice
            </Button>
          </div>
        </CardFooter>
      ) : null}
    </Card>
  );
}

function FrameOption({
  frame,
  checked,
  disabled,
  onChange,
  thumbnail,
}: {
  frame: FigmaFrameDto;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
  thumbnail: string | null;
}) {
  const render =
    frame.selected && (frame.image === null || !frame.image.current)
      ? frame.image
        ? 'Render outdated'
        : 'Render pending'
      : null;
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-2 has-data-checked:border-primary/50 has-data-checked:bg-primary/5 has-data-disabled:cursor-default">
      <Checkbox
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onCheckedChange={(next) => onChange(next === true)}
      />
      <div className="h-16 w-12 shrink-0 overflow-hidden rounded border bg-muted">
        {thumbnail ? (
          // biome-ignore lint/performance/noImgElement: authenticated API image, not a static asset
          <img
            src={thumbnail}
            alt=""
            loading="lazy"
            className="size-full object-cover object-top"
          />
        ) : null}
      </div>
      <span className="grid min-w-0 gap-0.5">
        <span className="truncate text-sm font-medium">{frame.name}</span>
        <span className="text-xs text-muted-foreground">
          {frame.width} × {frame.height}
          {frame.section ? ` · ${frame.section}` : ''} · {frame.layers} layers
        </span>
        {render ? <span className="text-xs text-muted-foreground">{render}</span> : null}
      </span>
    </label>
  );
}
