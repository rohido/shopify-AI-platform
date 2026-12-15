'use client';

import type { PrivacyDto } from '@qa/core';
import { ShieldCheckIcon } from 'lucide-react';
import Link from 'next/link';
import { PageHeader } from '@/components/common/page-header';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '@/components/ui/empty';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { isApiError } from '@/lib/api/client';
import { usePrivacy } from '@/lib/api/privacy';
import { APP_NAME } from '@/lib/brand';

/** Change it together with the text below. */
const LAST_CHANGED = '15 December 2026';

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-2">
      <h2 className="font-heading text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Points({ children }: { children: React.ReactNode }) {
  return <ul className="list-disc space-y-1.5 pl-5">{children}</ul>;
}

function SubProcessors({ list }: { list: PrivacyDto['subProcessors'] }) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Company</TableHead>
            <TableHead>What for</TableHead>
            <TableHead>What it sees</TableHead>
            <TableHead>Where</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {list.map(({ name, purpose, data, location }) => (
            <TableRow key={`${name}-${purpose}`}>
              <TableCell className="font-medium whitespace-normal">{name}</TableCell>
              <TableCell className="min-w-40 whitespace-normal">{purpose}</TableCell>
              <TableCell className="min-w-56 whitespace-normal">{data}</TableCell>
              <TableCell className="whitespace-normal">{location ?? 'Ask us'}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function Policy({ policy }: { policy: PrivacyDto }) {
  const { company, retention, subProcessors, sellsPlans } = policy;
  const contact = (
    <a href={`mailto:${company.email}`} className="font-medium underline underline-offset-4">
      {company.email}
    </a>
  );
  return (
    <div className="space-y-8 leading-relaxed">
      <Section title="Who is responsible">
        <p>
          {APP_NAME} is run by {company.name}, {company.address}. Write to {contact} about anything
          on this page.
        </p>
      </Section>

      <Section title="What we keep about you, and why">
        <Points>
          <li>
            <strong>Your account:</strong> name, email address and a scrambled form of your password
            that can’t be turned back into it. You can’t sign in without them, and people in your
            workspace see who did what.
          </li>
          <li>
            <strong>Sign-ins:</strong> IP address, browser and time, to protect your account. A
            sign-in ends {retention.sessionDays} days after your last visit and is then removed.
          </li>
          <li>
            <strong>What you do in a workspace:</strong> audits you start, settings you change,
            comments you write, some with the IP address they came from. A workspace’s admins can
            look up who changed what.
          </li>
          <li>
            <strong>Emails we send you:</strong> address, subject and time, for{' '}
            {retention.evidenceDays} days, to find out why one didn’t arrive.
          </li>
          {sellsPlans ? (
            <li>
              <strong>Your workspace’s subscription:</strong> plan, price and dates. Cards and bank
              details are entered with our payment provider and never reach us.
            </li>
          ) : null}
        </Points>
        <p>
          We need the first and the last to provide the service you signed up for; the rest serves
          our legitimate interest in keeping it safe and working.
        </p>
      </Section>

      <Section title="What we keep about the stores you audit">
        <Points>
          <li>
            <strong>Public pages,</strong> as any visitor sees them: their text, pictures,
            screenshots and technical details. If a page names a person, for example in a review,
            the copy does too.
          </li>
          <li>
            <strong>Data from the store’s admin,</strong> if you connect it: products, stock,
            locations, collections, articles, pages and menus. We only read, and we never ask for
            access to customers or orders.
          </li>
          <li>
            <strong>Design files,</strong> if you connect Figma: pictures and measurements of the
            frames you choose.
          </li>
          <li>
            <strong>Keys and passwords</strong> you give us for these connections. They are stored
            encrypted and never shown again.
          </li>
        </Points>
        <p>
          You decide which stores are audited, and we handle personal data found in them for you, on
          your instructions. Write to us if you need a data processing agreement.
        </p>
      </Section>

      <Section title="Who else handles data">
        <p>
          These companies work for us. We don’t sell data and show no ads. AI is optional: it can be
          switched off for a project, and every check works without it.
        </p>
        <SubProcessors list={subProcessors} />
        <p>
          Stores and design files are read from Shopify and Figma only where you connected them. A
          report you share by link can be opened by anyone who has the link, until it expires or you
          withdraw it.
        </p>
      </Section>

      <Section title="How long we keep it">
        <Points>
          <li>Your account: until you delete it, then it is erased at once.</li>
          <li>
            Projects and workspaces: as long as you keep them. Deleted ones can be brought back for{' '}
            {retention.graceDays} days, then they are erased.
          </li>
          <li>
            Data from a store’s admin: {retention.graceDays} days after the connection ends, or at
            once when Shopify asks us to erase it.
          </li>
          <li>
            Screenshots, recordings, reports and page details: {retention.evidenceDays} days. Those
            of the latest audit, and screenshots later audits are compared with, stay with the
            project.
          </li>
          <li>Copies of crawled pages: {retention.pageCopyDays} days.</li>
          <li>
            Technical logs hold no names, email or network addresses and are overwritten after a
            while.
          </li>
          <li>What was erased is gone from our backups after {retention.backupDays} more days.</li>
        </Points>
      </Section>

      <Section title="Cookies">
        <p>
          One cookie keeps you signed in; the app can’t work without it. Your browser also remembers
          the workspace you were in and whether you like it dark. There are no other cookies, and
          nobody measures what you do here.
        </p>
      </Section>

      <Section title="Your rights">
        <p>
          Under “Your account” you can correct your name and delete your account yourself; issues,
          audits and store data can be downloaded from their pages. For anything else, such as a
          copy of what we have about you, a correction, or an objection, write to {contact}. We
          answer within a month. You can also complain to the data protection authority where you
          live.
        </p>
      </Section>

      <Section title="How we protect it">
        <p>
          Connections are encrypted, and so are keys and passwords in our database. What people see
          and change depends on their role in a workspace, and changes are logged. If something does
          go wrong with your data, we tell you without delay.
        </p>
      </Section>

      <p className="text-sm text-muted-foreground">
        The service is meant for businesses, not for children. Last changed on {LAST_CHANGED}.
      </p>
    </div>
  );
}

export default function PrivacyPage() {
  const privacy = usePrivacy();
  return (
    <div className="mx-auto max-w-3xl space-y-8 p-4 py-8 md:p-10">
      <Link href="/" className="inline-flex items-center gap-2 font-medium">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary text-primary-foreground">
          <ShieldCheckIcon className="size-4" />
        </span>
        <span className="font-heading text-lg">{APP_NAME}</span>
      </Link>
      <PageHeader title="Privacy policy" />
      {privacy.isPending ? (
        <LoadingRows rows={6} />
      ) : isApiError(privacy.error, 404) ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyTitle>No policy published</EmptyTitle>
            <EmptyDescription>
              Ask whoever gave you access to this platform how it handles your data.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : privacy.isError ? (
        <ErrorState error={privacy.error} onRetry={() => void privacy.refetch()} />
      ) : (
        <Policy policy={privacy.data} />
      )}
    </div>
  );
}
