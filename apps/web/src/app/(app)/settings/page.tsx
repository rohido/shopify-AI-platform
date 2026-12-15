'use client';

import type { MemberDto, MemberRole } from '@qa/core';
import { Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { AiUsageCard } from '@/components/ai/ai-usage-card';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { InviteMemberDialog } from '@/components/members/invite-member-dialog';
import { PendingInvitations } from '@/components/members/pending-invitations';
import { ROLE_ITEMS } from '@/components/members/roles';
import { PlanUsageCard } from '@/components/plans/plan-usage-card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useMe } from '@/lib/api/auth';
import { useMembers, useRemoveMember, useUpdateMember } from '@/lib/api/organizations';
import { formatRelative } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';

function MemberRow({
  member,
  isSelf,
  isLastOwner,
}: {
  member: MemberDto;
  isSelf: boolean;
  /** The only owner can't be demoted or removed (the API enforces this too). */
  isLastOwner: boolean;
}) {
  const { can } = useActiveOrg();
  const update = useUpdateMember();
  const remove = useRemoveMember();
  const manageable = can('ADMIN') && !isLastOwner && (member.role !== 'OWNER' || can('OWNER'));
  const roleItems = ROLE_ITEMS.filter((item) => item.value !== 'OWNER' || can('OWNER'));

  function changeRole(role: MemberRole) {
    update.mutate(
      { memberId: member.id, role },
      {
        onSuccess: () => toast.success(`${member.name} is now ${role.toLowerCase()}`),
        onError: (error) => toast.error(errorMessage(error)),
      },
    );
  }

  return (
    <TableRow>
      <TableCell>
        <div className="font-medium">
          {member.name}
          {isSelf ? <span className="ml-2 text-xs text-muted-foreground">(you)</span> : null}
        </div>
        <div className="text-xs text-muted-foreground">{member.email}</div>
      </TableCell>
      <TableCell>
        {manageable ? (
          <Select
            items={roleItems}
            value={member.role}
            onValueChange={(value) => value && value !== member.role && changeRole(value)}
            disabled={update.isPending}
          >
            <SelectTrigger size="sm" className="w-32" aria-label={`Role of ${member.name}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {roleItems.map((item) => (
                <SelectItem key={item.value} value={item.value}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Badge variant="secondary">{member.role.toLowerCase()}</Badge>
        )}
      </TableCell>
      <TableCell className="whitespace-nowrap text-muted-foreground">
        {formatRelative(member.createdAt)}
      </TableCell>
      <TableCell className="text-right">
        {manageable ? (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Remove ${member.name}`}
            disabled={remove.isPending}
            onClick={() =>
              remove.mutate(member.id, {
                onSuccess: () => toast.success(`${member.name} removed`),
                onError: (error) => toast.error(errorMessage(error)),
              })
            }
          >
            <Trash2Icon />
          </Button>
        ) : null}
      </TableCell>
    </TableRow>
  );
}

export default function SettingsPage() {
  const { organization, can } = useActiveOrg();
  const me = useMe();
  const members = useMembers();

  return (
    <>
      <PageHeader
        title="Settings"
        description="Organization details, team access, plan and usage."
      />

      <Card>
        <CardHeader>
          <CardTitle>{organization.name}</CardTitle>
          <CardDescription>
            Slug <code className="font-mono text-xs">{organization.slug}</code> · your role:{' '}
            {organization.role.toLowerCase()}
          </CardDescription>
        </CardHeader>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4">
          <div className="space-y-1">
            <CardTitle>Members</CardTitle>
            <CardDescription>
              Owners and admins manage access. Viewers can see everything but change nothing.
            </CardDescription>
          </div>
          {can('ADMIN') ? <InviteMemberDialog /> : null}
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {members.isPending ? (
            <LoadingRows rows={2} />
          ) : members.isError ? (
            <ErrorState error={members.error} onRetry={() => void members.refetch()} />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Joined</TableHead>
                  <TableHead className="w-12">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.data.map((member) => (
                  <MemberRow
                    key={member.id}
                    member={member}
                    isSelf={member.userId === me.data?.user.id}
                    isLastOwner={
                      member.role === 'OWNER' &&
                      members.data.filter((m) => m.role === 'OWNER').length === 1
                    }
                  />
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      {can('ADMIN') ? <PendingInvitations /> : null}

      <PlanUsageCard />

      <AiUsageCard editable={can('ADMIN')} />
    </>
  );
}
