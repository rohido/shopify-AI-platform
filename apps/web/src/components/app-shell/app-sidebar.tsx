'use client';

import type { UserDto } from '@qa/core';
import {
  ActivityIcon,
  BugIcon,
  FileTextIcon,
  FolderKanbanIcon,
  LayoutDashboardIcon,
  type LucideIcon,
  PlugIcon,
  ServerCogIcon,
  SettingsIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '@/components/ui/sidebar';
import { OrgSwitcher } from './org-switcher';
import { UserMenu } from './user-menu';

interface NavItem {
  title: string;
  href: string;
  icon: LucideIcon;
}

/** Main navigation exactly as specified in PRD §16.1. */
const PRIMARY_NAV: NavItem[] = [
  { title: 'Dashboard', href: '/dashboard', icon: LayoutDashboardIcon },
  { title: 'Projects', href: '/projects', icon: FolderKanbanIcon },
  { title: 'Audits', href: '/audits', icon: ActivityIcon },
  { title: 'Issues', href: '/issues', icon: BugIcon },
  { title: 'Reports', href: '/reports', icon: FileTextIcon },
];

const SECONDARY_NAV: NavItem[] = [
  { title: 'Integrations', href: '/integrations', icon: PlugIcon },
  { title: 'Settings', href: '/settings', icon: SettingsIcon },
];

function NavGroup({ label, items }: { label: string; items: NavItem[] }) {
  const pathname = usePathname();
  return (
    <SidebarGroup>
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((item) => {
            const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
            return (
              <SidebarMenuItem key={item.href}>
                <SidebarMenuButton
                  isActive={active}
                  tooltip={item.title}
                  render={<Link href={item.href} aria-current={active ? 'page' : undefined} />}
                >
                  <item.icon />
                  <span>{item.title}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}

/** Only for the people who run the platform. */
const OPERATOR_NAV: NavItem[] = [{ title: 'Operations', href: '/operations', icon: ServerCogIcon }];

export function AppSidebar({ user, operator }: { user: UserDto; operator: boolean }) {
  return (
    <Sidebar collapsible="icon">
      <SidebarHeader>
        <OrgSwitcher />
      </SidebarHeader>
      <SidebarContent>
        <NavGroup label="Workspace" items={PRIMARY_NAV} />
        <NavGroup label="Configure" items={SECONDARY_NAV} />
        {operator ? <NavGroup label="Platform" items={OPERATOR_NAV} /> : null}
      </SidebarContent>
      <SidebarFooter>
        <UserMenu user={user} />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
