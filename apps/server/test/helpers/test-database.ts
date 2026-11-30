/**
 * Safety net: integration tests truncate tables, so they only ever touch a database whose name
 * contains "test" (e.g. qa_test). Anything else aborts the run.
 */
export function assertTestDatabase(databaseUrl: string | undefined): string {
  if (!databaseUrl) {
    throw new Error('TEST_DATABASE_URL is required for integration tests');
  }
  const databaseName = new URL(databaseUrl).pathname.replace(/^\//, '');
  if (!/test/i.test(databaseName)) {
    throw new Error(
      `Refusing to use database "${databaseName}" for tests: name must contain "test"`,
    );
  }
  return databaseUrl;
}
