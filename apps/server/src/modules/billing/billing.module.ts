import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Module,
  Post,
  type RawBodyRequest,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  type BillingDto,
  type CheckoutInput,
  type CheckoutResultInput,
  checkoutResultSchema,
  checkoutSchema,
  type RedirectDto,
} from '@qa/core';
import type { Request } from 'express';
import { APP_CONFIG, type AppConfig } from '../../common/config/app-config.js';
import { AppError } from '../../common/errors/app-error.js';
import {
  type AuthContext,
  CurrentAuth,
  CurrentOrg,
  MinRole,
  type OrgContext,
  Public,
} from '../../common/http/request-context.js';
import { OrgGuard } from '../organizations/org.guard.js';
import { OrganizationsModule } from '../organizations/organizations.module.js';
import { PlansModule } from '../plans/plans.module.js';
import { BillingService } from './billing.service.js';
import {
  BILLING_PROVIDER,
  type BillingProvider,
  BillingSignatureError,
} from './billing-provider.js';
import { StripeBilling } from './stripe-billing.js';

/** The workspace's subscription: everyone sees it, only its owners spend money. */
@Controller('organizations/:organizationId/billing')
@UseGuards(OrgGuard)
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get()
  get(@CurrentOrg() org: OrgContext): Promise<BillingDto> {
    return this.billing.overview(org.organizationId);
  }

  @Post('checkout')
  @HttpCode(200)
  @MinRole('OWNER')
  checkout(
    @CurrentOrg() org: OrgContext,
    @CurrentAuth() auth: AuthContext,
    @Body({ schema: checkoutSchema }) body: CheckoutInput,
  ): Promise<RedirectDto> {
    return this.billing.checkout(org, auth.userId, body);
  }

  /** After the payment page sent the browser back. */
  @Post('checkout/result')
  @HttpCode(200)
  @MinRole('OWNER')
  confirm(
    @CurrentOrg() org: OrgContext,
    @Body({ schema: checkoutResultSchema }) body: CheckoutResultInput,
  ): Promise<BillingDto> {
    return this.billing.confirm(org, body.checkoutId);
  }

  @Post('change-plan')
  @HttpCode(200)
  @MinRole('OWNER')
  changePlan(@CurrentOrg() org: OrgContext): Promise<RedirectDto> {
    return this.billing.manage(org, true);
  }

  @Post('manage')
  @HttpCode(200)
  @MinRole('OWNER')
  manage(@CurrentOrg() org: OrgContext): Promise<RedirectDto> {
    return this.billing.manage(org, false);
  }
}

/** Messages from the payment provider: signed, and answered with an error to get them again. */
@Controller('webhooks/stripe')
@Public()
export class StripeWebhookController {
  constructor(private readonly billing: BillingService) {}

  @Post()
  @HttpCode(200)
  async receive(
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature: string | undefined,
  ): Promise<{ ok: true }> {
    try {
      await this.billing.notified(request.rawBody ?? Buffer.alloc(0), signature);
    } catch (error) {
      if (error instanceof BillingSignatureError) {
        throw new AppError(HttpStatus.UNAUTHORIZED, 'UNAUTHENTICATED', error.message);
      }
      throw error;
    }
    return { ok: true };
  }
}

const providerOf = ({ billing }: AppConfig): BillingProvider | null =>
  billing ? new StripeBilling(billing.stripe) : null;

/** Shared by the API and the worker, which ends subscriptions of erased workspaces. */
@Module({
  imports: [PlansModule],
  providers: [
    BillingService,
    { provide: BILLING_PROVIDER, inject: [APP_CONFIG], useFactory: providerOf },
  ],
  exports: [BillingService],
})
export class BillingModule {}

@Module({
  imports: [BillingModule, OrganizationsModule],
  controllers: [BillingController, StripeWebhookController],
})
export class BillingApiModule {}
