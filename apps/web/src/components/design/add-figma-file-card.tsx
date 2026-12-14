'use client';

import { FIGMA_APP_HOST } from '@qa/core';
import { FilePlusIcon } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { TextField } from '@/components/common/text-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { useAddFigmaFile } from '@/lib/api/design';
import { errorMessage } from '@/lib/forms';

/** Adds a design file by its link; its frames are read in the background. */
export function AddFigmaFileCard({
  projectId,
  disabled,
}: {
  projectId: string;
  disabled: boolean;
}) {
  const add = useAddFigmaFile(projectId);
  const [link, setLink] = useState('');
  const [error, setError] = useState<string>();

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FilePlusIcon className="size-4" />
          Add a design file
        </CardTitle>
        <CardDescription>
          Paste the link Figma gives for the file (Share → Copy link). Its frames are read in the
          background; then choose the ones to compare with the store.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
          onSubmit={(event) => {
            event.preventDefault();
            setError(undefined);
            add.mutate(
              { link },
              {
                onSuccess: () => {
                  setLink('');
                  toast.success('File added: reading its frames');
                },
                onError: (failure) => setError(errorMessage(failure)),
              },
            );
          }}
        >
          <div className="min-w-0 flex-1">
            <TextField
              label="Figma file link"
              placeholder={`https://www.${FIGMA_APP_HOST}/design/…`}
              autoComplete="off"
              spellCheck={false}
              value={link}
              error={error}
              disabled={disabled}
              onChange={(event) => setLink(event.target.value)}
            />
          </div>
          <Button
            type="submit"
            className={error ? 'sm:mb-7' : undefined}
            disabled={disabled || add.isPending || link.trim() === ''}
          >
            {add.isPending ? <Spinner data-icon="inline-start" /> : null}
            Add file
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
