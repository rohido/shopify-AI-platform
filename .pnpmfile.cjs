/**
 * Leaves out dependencies of dependencies that production never loads but would carry (P13-07).
 *
 * - `@prisma/client` names Prisma's CLI and TypeScript as optional peers. The CLI is a dev dependency
 *   of @qa/server, so pnpm linked it to the client and `deploy --prod` took it along: studio, schema
 *   engines, a whole Postgres, React… about 250 MB.
 * - Lighthouse brings Sentry's SDK (70 MB) only to report its own errors to Google, which is off by
 *   default and stays off.
 */
function readPackage(pkg) {
  if (pkg.name === '@prisma/client') {
    pkg.peerDependencies = {};
    pkg.peerDependenciesMeta = {};
  }
  if (pkg.name === 'lighthouse') {
    delete pkg.dependencies['@sentry/node'];
  }
  return pkg;
}

module.exports = { hooks: { readPackage } };
