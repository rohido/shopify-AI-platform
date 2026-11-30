import { PageHeader } from '@/components/common/page-header';
import { ReportsCenter } from '@/components/reports/reports-center';

export default function ReportsPage() {
  return (
    <>
      <PageHeader
        title="Reports"
        description="Executive and module reports as PDF or read-only share links for clients."
      />
      <ReportsCenter />
    </>
  );
}
