import { FileTextIcon } from 'lucide-react';
import { ComingSoon } from '@/components/common/coming-soon';
import { PageHeader } from '@/components/common/page-header';

export default function ReportsPage() {
  return (
    <>
      <PageHeader
        title="Reports"
        description="Executive and module reports you can share with clients."
      />
      <ComingSoon
        icon={FileTextIcon}
        title="Reports are on the roadmap"
        description="Once audits produce findings, reports turn them into client-ready deliverables."
        phase="Phase 6"
        bullets={[
          'Executive summary with scores, critical findings and top recommendations',
          'Detailed UI, UX, SEO, content and security reports',
          'PDF and CSV export, read-only share links',
          'Comparison with the previous audit: new, fixed and reopened issues',
        ]}
      />
    </>
  );
}
