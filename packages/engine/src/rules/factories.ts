import { evidenceList } from '@qa/core';
import type { z } from 'zod';
import type { AuditPage, CrawlAuditInput, Finding, Rule, RuleMeta } from '../types.js';
import { defineRule } from '../types.js';
import {
  documents,
  documentUrl,
  groupBy,
  normalizeText,
  pageEvidence,
  shortHash,
} from './helpers.js';

type PageCheckResult = Omit<Finding, 'entityKey' | 'pageUrl'> | null;

type FactoryMeta<Options> = Omit<RuleMeta, 'scope'> & { options?: z.ZodType<Options> };

/**
 * A rule judged document by document: one issue per failing page, keyed by the URL the content
 * was served from. Every page it saw is reported as checked, so fixes verify per page: also one the
 * rule has nothing to say about any more (a title that is gone can't be too long).
 */
export function pageRule<Options = undefined>(
  spec: FactoryMeta<Options> & {
    appliesTo: (page: AuditPage, input: CrawlAuditInput) => boolean;
    /** Pages this crawl can't decide, because what they point to wasn't read: their issues stay. */
    undecided?: (page: AuditPage, input: CrawlAuditInput) => boolean;
    check: (page: AuditPage, input: CrawlAuditInput, options: Options) => PageCheckResult;
  },
): Rule<CrawlAuditInput> {
  const { appliesTo, undecided = () => false, check, ...meta } = spec;
  return defineRule<CrawlAuditInput, Options>({
    ...meta,
    scope: 'PAGE',
    evaluate(input, options) {
      const pages = documents(input).filter((page) => appliesTo(page, input));
      const findings: Finding[] = [];
      for (const page of pages) {
        const result = check(page, input, options);
        if (result) {
          findings.push({
            entityKey: documentUrl(page),
            pageUrl: documentUrl(page),
            ...result,
            evidence: [pageEvidence(page), ...result.evidence],
          });
        }
      }
      const checked = documents(input).filter((page) => !undecided(page, input));
      return { applicable: pages.length, findings, checked: checked.map(documentUrl) };
    },
  });
}

/** Flags groups of documents sharing a normalized value (duplicate titles, descriptions…). */
export function duplicateValueRule(
  spec: FactoryMeta<undefined> & {
    label: string;
    candidates: (page: AuditPage) => boolean;
    value: (page: AuditPage) => string | null;
  },
): Rule<CrawlAuditInput> {
  const { label, candidates, value, ...meta } = spec;
  const keyPrefix = label.toLowerCase().replace(/\s+/g, '-');
  return defineRule<CrawlAuditInput>({
    ...meta,
    scope: 'GROUP',
    evaluate(input) {
      const pages = documents(input).filter(
        (page) => candidates(page) && (value(page) ?? '').trim() !== '',
      );
      const groups = groupBy(pages, (page) => normalizeText(value(page) ?? ''));
      const duplicates = [...groups].filter(([, group]) => group.length > 1);
      return {
        applicable: pages.length,
        failed: duplicates.reduce((sum, [, group]) => sum + group.length, 0),
        // A value still in use but no longer shared is a verified fix for its cluster.
        checked: [...groups.keys()].map((key) => `${keyPrefix}:${shortHash(key)}`),
        findings: duplicates.map(([key, group]) => {
          const shown = (group[0] && value(group[0])) ?? '';
          return {
            entityKey: `${keyPrefix}:${shortHash(key)}`,
            title: `${group.length} pages share the ${label.toLowerCase()} “${shown.slice(0, 80)}”`,
            evidence: [
              { kind: 'text', label, value: shown },
              evidenceList('Pages', group.map(documentUrl)),
            ],
          };
        }),
      };
    },
  });
}

/** One site-wide issue listing every document with a theme-level problem (e.g. missing lang). */
export function templateGapRule(
  spec: FactoryMeta<undefined> & {
    appliesTo: (page: AuditPage) => boolean;
    fails: (page: AuditPage) => boolean;
    summary: (count: number) => string;
  },
): Rule<CrawlAuditInput> {
  const { appliesTo, fails, summary, ...meta } = spec;
  return defineRule<CrawlAuditInput>({
    ...meta,
    scope: 'GROUP',
    evaluate(input) {
      const pages = documents(input).filter(appliesTo);
      const failing = pages.filter(fails);
      return {
        applicable: pages.length,
        failed: failing.length,
        checked: pages.length > 0 ? ['site'] : [],
        findings:
          failing.length === 0
            ? []
            : [
                {
                  entityKey: 'site',
                  title: summary(failing.length),
                  detail: `${failing.length} of ${pages.length} pages`,
                  evidence: [evidenceList('Pages', failing.map(documentUrl))],
                },
              ],
      };
    },
  });
}
