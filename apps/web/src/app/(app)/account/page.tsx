'use client';

import { DeleteAccountCard } from '@/components/account/delete-account-card';
import { PasswordCard } from '@/components/account/password-card';
import { ProfileCard } from '@/components/account/profile-card';
import { PageHeader } from '@/components/common/page-header';
import { PrivacyLink } from '@/components/common/privacy-link';

export default function AccountPage() {
  return (
    <>
      <PageHeader title="Your account" description="You, in every workspace you are in." />
      <ProfileCard />
      <PasswordCard />
      <DeleteAccountCard />
      <PrivacyLink />
    </>
  );
}
