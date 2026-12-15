'use client';

import {
  DESIGN_IMAGE_TYPES,
  type DesignedPageType,
  type FigmaFileDto,
  type NamedViewport,
} from '@qa/core';
import { AlertTriangleIcon, UploadIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { type DesignReferenceChange, useChangeDesignReference } from '@/lib/api/design';
import { errorMessage } from '@/lib/forms';
import { PAGE_TYPE_LABELS } from '@/lib/pages';

/** Frames by how close their width is to the screen, then by name: the right one is near the top. */
function framesFor(file: FigmaFileDto, { width }: NamedViewport) {
  const distance = (frameWidth: number) => Math.abs(Math.log(frameWidth / width));
  return [...file.frames].sort(
    (a, b) => distance(a.width) - distance(b.width) || a.name.localeCompare(b.name),
  );
}

/** Picks what a kind of page is compared with: a frame of a design file, or a screenshot (P10-02). */
export function ChooseDesignDialog({
  projectId,
  pageType,
  viewport,
  files,
  trigger,
}: {
  projectId: string;
  pageType: DesignedPageType;
  viewport: NamedViewport;
  files: readonly FigmaFileDto[];
  trigger: React.ReactElement;
}) {
  const [open, setOpen] = useState(false);
  const [frameId, setFrameId] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const uploadId = useId();
  const change = useChangeDesignReference(projectId);
  const withFrames = files.filter((file) => file.frames.length > 0);
  const items = withFrames.flatMap((file) =>
    file.frames.map(({ id, name }) => ({ value: id, label: name })),
  );
  const what = `${PAGE_TYPE_LABELS[pageType]} · ${viewport.name}`;

  async function apply(input: DesignReferenceChange) {
    setError(undefined);
    try {
      await change.mutateAsync(input);
      toast.success(`${what}: design chosen`);
      setOpen(false);
      setFrameId(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setError(undefined);
      }}
    >
      <DialogTrigger render={trigger} />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{what}</DialogTitle>
          <DialogDescription>
            What this page should look like on a screen {viewport.width} pixels wide.
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <Alert variant="destructive">
            <AlertTriangleIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        {withFrames.length > 0 ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Field className="min-w-0 flex-1">
              <FieldLabel>Frame of a design file</FieldLabel>
              <Select items={items} value={frameId} onValueChange={setFrameId}>
                <SelectTrigger className="w-full" aria-label="Frame">
                  <SelectValue placeholder="Choose a frame" />
                </SelectTrigger>
                <SelectContent>
                  {withFrames.map((file) => (
                    <SelectGroup key={file.id}>
                      <SelectLabel>{file.name}</SelectLabel>
                      {framesFor(file, viewport).map((frame) => (
                        <SelectItem key={frame.id} value={frame.id}>
                          {frame.name} · {frame.width} × {frame.height}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Button
              disabled={frameId === null || change.isPending}
              onClick={() =>
                frameId && void apply({ kind: 'FRAME', pageType, viewport: viewport.name, frameId })
              }
            >
              {change.isPending ? <Spinner data-icon="inline-start" /> : null}
              Use this frame
            </Button>
          </div>
        ) : null}
        <Field>
          <FieldLabel htmlFor={uploadId}>
            <UploadIcon className="size-4" />
            {withFrames.length > 0 ? 'Or upload a screenshot' : 'Upload a screenshot'}
          </FieldLabel>
          <Input
            id={uploadId}
            type="file"
            accept={DESIGN_IMAGE_TYPES.join(',')}
            disabled={change.isPending}
            onChange={(event) => {
              const file = event.target.files?.[0];
              // The same file can be picked again after an error.
              event.target.value = '';
              if (file) {
                void apply({ kind: 'SCREENSHOT', pageType, viewport: viewport.name, file });
              }
            }}
          />
          <FieldDescription>
            PNG, JPEG or WebP of the whole page. A frame compares texts, fonts and colors one by
            one; a screenshot only shows where the page looks different.
          </FieldDescription>
        </Field>
      </DialogContent>
    </Dialog>
  );
}
