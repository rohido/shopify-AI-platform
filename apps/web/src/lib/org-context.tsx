'use client';

import { hasRole, type MemberRole, type OrganizationDto, type RetentionDto } from '@qa/core';
import { createContext, useCallback, useContext, useMemo, useState } from 'react';

const STORAGE_KEY = 'qa.activeOrganization';

interface OrgContextValue {
  orgId: string;
  organization: OrganizationDto;
  organizations: OrganizationDto[];
  role: MemberRole;
  /** How long the platform keeps things, for the texts that promise it. */
  retention: RetentionDto;
  /** True when the current user's role in the active organization is at least `role`. */
  can: (role: MemberRole) => boolean;
  switchOrganization: (orgId: string) => void;
}

const OrgContext = createContext<OrgContextValue | null>(null);

function readStoredOrgId(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Makes `orgId` the active organization, also on the next load (e.g. right after joining it). */
export function rememberActiveOrganization(orgId: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, orgId);
  } catch {
    // Storage unavailable (private mode): selection simply won't persist.
  }
}

/** Holds the organization the user is working in; every org-scoped request uses it. */
export function OrgProvider({
  organizations,
  retention,
  children,
}: {
  /** At least one: without any there is nothing to work in. */
  organizations: OrganizationDto[];
  retention: RetentionDto;
  children: React.ReactNode;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(() => readStoredOrgId());

  const organization =
    organizations.find((org) => org.id === selectedId) ?? (organizations[0] as OrganizationDto);

  const switchOrganization = useCallback((orgId: string) => {
    rememberActiveOrganization(orgId);
    setSelectedId(orgId);
  }, []);

  const value = useMemo<OrgContextValue>(
    () => ({
      orgId: organization.id,
      organization,
      organizations,
      role: organization.role,
      retention,
      can: (role) => hasRole(organization.role, role),
      switchOrganization,
    }),
    [organization, organizations, retention, switchOrganization],
  );

  return <OrgContext.Provider value={value}>{children}</OrgContext.Provider>;
}

export function useActiveOrg(): OrgContextValue {
  const value = useContext(OrgContext);
  if (!value) {
    throw new Error('useActiveOrg must be used inside <OrgProvider>');
  }
  return value;
}
