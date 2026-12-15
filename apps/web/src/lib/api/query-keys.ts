/** Every org-scoped key starts with ['org', orgId] so switching organizations never mixes data. */
export const queryKeys = {
  me: ['me'] as const,
  privacy: ['privacy'] as const,
  /** The platform's own, for operators: no organization's. */
  queues: ['operations', 'queues'] as const,
  problems: ['operations', 'problems'] as const,
  failedJobs: (queue: string, page: number) =>
    ['operations', 'queues', queue, 'failed', page] as const,
  org: (orgId: string) => ['org', orgId] as const,
  members: (orgId: string) => ['org', orgId, 'members'] as const,
  aiUsage: (orgId: string) => ['org', orgId, 'ai-usage'] as const,
  planUsage: (orgId: string) => ['org', orgId, 'plan'] as const,
  billing: (orgId: string) => ['org', orgId, 'billing'] as const,
  auditLog: (orgId: string, filters: Record<string, string | number | undefined>) =>
    ['org', orgId, 'audit-log', filters] as const,
  auditLogPeople: (orgId: string) => ['org', orgId, 'audit-log', 'people'] as const,
  projects: (orgId: string) => ['org', orgId, 'projects'] as const,
  deletedProjects: (orgId: string) => ['org', orgId, 'deleted-projects'] as const,
  project: (orgId: string, projectId: string) => ['org', orgId, 'projects', projectId] as const,
  projectOverview: (orgId: string, projectId: string) =>
    ['org', orgId, 'projects', projectId, 'overview'] as const,
  runs: (orgId: string, filters: { projectId?: string; page: number; pageSize: number }) =>
    ['org', orgId, 'runs', filters] as const,
  allRuns: (orgId: string) => ['org', orgId, 'runs'] as const,
  run: (orgId: string, runId: string) => ['org', orgId, 'run', runId] as const,
  pages: (orgId: string, projectId: string, filters: Record<string, string | number | undefined>) =>
    ['org', orgId, 'projects', projectId, 'pages', filters] as const,
  page: (orgId: string, projectId: string, pageId: string) =>
    ['org', orgId, 'projects', projectId, 'page', pageId] as const,
  verification: (orgId: string, projectId: string) =>
    ['org', orgId, 'projects', projectId, 'verification'] as const,
  projectRules: (orgId: string, projectId: string) =>
    ['org', orgId, 'project', projectId, 'rules'] as const,
  allIssues: (orgId: string) => ['org', orgId, 'issues'] as const,
  issues: (orgId: string, filters: Record<string, string | number | undefined>) =>
    ['org', orgId, 'issues', 'list', filters] as const,
  issue: (orgId: string, issueId: string) => ['org', orgId, 'issues', 'detail', issueId] as const,
  runResults: (orgId: string, runId: string) => ['org', orgId, 'run', runId, 'results'] as const,
  moduleResults: (orgId: string, runId: string, module: string) =>
    ['org', orgId, 'run', runId, 'results', module] as const,
  store: (orgId: string, projectId: string) =>
    ['org', orgId, 'projects', projectId, 'store'] as const,
  /** A project's design files; every project's view shows the workspace's Figma connection. */
  design: (orgId: string, projectId: string) =>
    ['org', orgId, 'projects', projectId, 'design'] as const,
  storeList: (
    orgId: string,
    projectId: string,
    kind: string,
    filters: Record<string, string | number | undefined>,
  ) => ['org', orgId, 'projects', projectId, 'store', kind, filters] as const,
};
