'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { TextField } from '@/components/common/text-field';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useDeleteOrganization } from '@/lib/api/organizations';
import { queryKeys } from '@/lib/api/query-keys';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';

/** An owner closes the workspace for everyone (P13-10); its name has to be typed to confirm. */
export function DeleteWorkspaceCard() {
  const { organization, retention } = useActiveOrg();
  const router = useRouter();
  const queryClient = useQueryClient();
  const remove = useDeleteOrganization();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');

  async function confirm(event: React.FormEvent) {
    event.preventDefault();
    try {
      await remove.mutateAsync({ name: typed });
      toast.success(`${organization.name} was deleted`);
      queryClient.removeQueries({ queryKey: queryKeys.org(organization.id) });
      router.replace('/dashboard');
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    } catch (error) {
      toast.error(errorMessage(error));
    }
  }

  return (
    <Card className="ring-destructive/30">
      <CardHeader>
        <CardTitle>Delete workspace</CardTitle>
        <CardDescription>
          Closes the workspace for every member at once. After {retention.graceDays} days its
          projects, audits, issues and files are erased for good.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Dialog
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            setTyped('');
          }}
        >
          <DialogTrigger
            render={
              <Button variant="destructive">
                <Trash2Icon data-icon="inline-start" />
                Delete workspace
              </Button>
            }
          />
          <DialogContent>
            <form onSubmit={(event) => void confirm(event)} className="grid gap-4">
              <DialogHeader>
                <DialogTitle>Delete {organization.name}?</DialogTitle>
                <DialogDescription>
                  Nobody can open it any more, its audits stop, and shared report links and
                  invitations end. Owners and admins are told by email. Only the platform’s support
                  can bring it back, within {retention.graceDays} days.
                </DialogDescription>
              </DialogHeader>
              <TextField
                label={`Type “${organization.name}” to confirm`}
                autoComplete="off"
                value={typed}
                onChange={(event) => setTyped(event.target.value)}
              />
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="destructive"
                  disabled={typed.trim() !== organization.name || remove.isPending}
                >
                  {remove.isPending ? <Spinner data-icon="inline-start" /> : null}
                  Delete workspace
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      </CardContent>
    </Card>
  );
}
