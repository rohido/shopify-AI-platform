import { HttpStatus, Injectable } from '@nestjs/common';
import type {
  ProjectRuleDto,
  RuleCatalogDto,
  RuleOverride,
  RuleOverrides,
  Severity,
} from '@qa/core';
import { allowedSeverity, findRule, type RuleCatalogEntry, ruleCatalog } from '@qa/engine';
import { AppError } from '../../common/errors/app-error.js';
import { toJsonObject } from '../../common/prisma/json.js';
import { PrismaService } from '../../common/prisma/prisma.service.js';
import { AuditLogService } from '../audit-logs/audit-log.service.js';
import { parseStoredConfiguration } from '../projects/project.mapper.js';

const asOptions = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function toCatalogDto(entry: RuleCatalogEntry): RuleCatalogDto {
  return {
    id: entry.id,
    module: entry.module,
    category: entry.category,
    severity: entry.severity,
    findingType: entry.findingType,
    scope: entry.scope,
    title: entry.title,
    description: entry.description,
    recommendation: entry.recommendation,
    weight: entry.weight ?? 1,
    confidence: entry.confidence ?? 1,
    advisory: entry.advisory,
    defaultEnabled: entry.defaultEnabled,
    defaultOptions: asOptions(entry.defaultOptions),
    optionEditors: entry.optionEditors,
  };
}

const CATALOG = ruleCatalog().map(toCatalogDto);

function toProjectRule(rule: RuleCatalogDto, override: RuleOverride | undefined): ProjectRuleDto {
  const informational = rule.severity === 'INFO';
  return {
    ...rule,
    override: override ?? null,
    enabled: override?.enabled ?? rule.defaultEnabled,
    effectiveSeverity: informational
      ? 'INFO'
      : allowedSeverity(rule, override?.severity ?? rule.severity),
    effectiveWeight: rule.advisory ? rule.weight : (override?.weight ?? rule.weight),
    effectiveOptions: rule.defaultOptions ? { ...rule.defaultOptions, ...override?.options } : null,
  };
}

/**
 * Per-project rule configuration (P4-01, D-025): enable/disable, severity, weight and tunables,
 * stored in the project's audit configuration and copied onto every new audit. Options are
 * validated by the rule's own schema here, so a bad value is rejected instead of silently ignored.
 */
@Injectable()
export class RuleSettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLog: AuditLogService,
  ) {}

  catalog(): RuleCatalogDto[] {
    return CATALOG;
  }

  async list(organizationId: string, projectId: string): Promise<ProjectRuleDto[]> {
    const overrides = await this.overrides(organizationId, projectId);
    return CATALOG.map((rule) => toProjectRule(rule, overrides[rule.id]));
  }

  async update(
    organizationId: string,
    actorUserId: string,
    projectId: string,
    ruleId: string,
    input: RuleOverride,
  ): Promise<ProjectRuleDto> {
    const rule = CATALOG.find((entry) => entry.id === ruleId);
    const definition = findRule(ruleId);
    if (!rule || !definition) {
      throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Rule not found');
    }
    if (input.severity !== undefined && rule.severity === 'INFO') {
      throw this.invalid('Informational checks always report as INFO');
    }
    if (rule.advisory && input.severity === 'CRITICAL') {
      throw this.invalid('AI advice can’t be critical');
    }
    if (rule.advisory && input.weight !== undefined && input.weight !== 0) {
      throw this.invalid('AI advice never counts towards the score');
    }
    let options: Record<string, unknown> | undefined;
    if (input.options !== undefined) {
      if (!definition.optionsSchema) {
        throw this.invalid('This check has no settings');
      }
      const parsed = definition.optionsSchema.safeParse(input.options);
      if (!parsed.success) {
        throw this.invalid(
          parsed.error.issues
            .map((issue) => `${issue.path.join('.') || 'options'}: ${issue.message}`)
            .join('; '),
        );
      }
      options = asOptions(parsed.data) ?? undefined;
    }
    const override: RuleOverride = {
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
      ...(input.severity === undefined ? {} : { severity: input.severity as Severity }),
      ...(input.weight === undefined ? {} : { weight: input.weight }),
      ...(options === undefined ? {} : { options }),
    };
    await this.save(organizationId, actorUserId, projectId, ruleId, override);
    return toProjectRule(rule, override);
  }

  async reset(
    organizationId: string,
    actorUserId: string,
    projectId: string,
    ruleId: string,
  ): Promise<void> {
    if (!CATALOG.some((entry) => entry.id === ruleId)) {
      throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Rule not found');
    }
    await this.save(organizationId, actorUserId, projectId, ruleId, null);
  }

  private async overrides(organizationId: string, projectId: string): Promise<RuleOverrides> {
    const project = await this.prisma.project.findFirst({
      where: { id: projectId, organizationId, deletedAt: null },
      select: { configuration: true },
    });
    if (!project) {
      throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Project not found');
    }
    return parseStoredConfiguration(project.configuration).rules ?? {};
  }

  private async save(
    organizationId: string,
    actorUserId: string,
    projectId: string,
    ruleId: string,
    override: RuleOverride | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const project = await tx.project.findFirst({
        where: { id: projectId, organizationId, deletedAt: null },
        select: { configuration: true },
      });
      if (!project) {
        throw new AppError(HttpStatus.NOT_FOUND, 'NOT_FOUND', 'Project not found');
      }
      const configuration = parseStoredConfiguration(project.configuration);
      const { [ruleId]: _previous, ...others } = configuration.rules ?? {};
      const rules =
        override && Object.keys(override).length > 0 ? { ...others, [ruleId]: override } : others;
      await tx.project.update({
        where: { id: projectId },
        data: { configuration: toJsonObject({ ...configuration, rules }) },
      });
    });
    await this.auditLog.record({
      action: override ? 'rule.configured' : 'rule.reset',
      organizationId,
      actorUserId,
      resourceType: 'project',
      resourceId: projectId,
      metadata: { ruleId, ...(override ? { fields: Object.keys(override) } : {}) },
    });
  }

  private invalid(message: string): AppError {
    return new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', message);
  }
}
