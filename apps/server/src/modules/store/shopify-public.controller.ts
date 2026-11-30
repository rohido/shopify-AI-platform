import {
  Controller,
  Get,
  HttpCode,
  Post,
  Query,
  type RawBodyRequest,
  Req,
  Res,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { Public } from '../../common/http/request-context.js';
import { ShopifyWebhookService } from './shopify-webhook.service.js';
import { StoreConnectionService } from './store-connection.service.js';

const header = (request: Request, name: string): string | undefined =>
  request.get(name) ?? undefined;

/** Endpoints Shopify calls directly (no session): the OAuth redirect and webhook deliveries. */
@Controller()
@Public()
export class ShopifyPublicController {
  constructor(
    private readonly connections: StoreConnectionService,
    private readonly webhooks: ShopifyWebhookService,
  ) {}

  @Get('integrations/shopify/callback')
  async callback(@Query() query: Record<string, unknown>, @Res() res: Response): Promise<void> {
    const params = Object.fromEntries(
      Object.entries(query).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    res.redirect(302, await this.connections.completeOAuth(params));
  }

  @Post('webhooks/shopify')
  @HttpCode(200)
  async webhook(@Req() request: RawBodyRequest<Request>): Promise<{ ok: true }> {
    await this.webhooks.handle({
      topic: header(request, 'x-shopify-topic'),
      shopDomain: header(request, 'x-shopify-shop-domain'),
      hmac: header(request, 'x-shopify-hmac-sha256'),
      webhookId: header(request, 'x-shopify-webhook-id') ?? header(request, 'x-shopify-event-id'),
      rawBody: request.rawBody ?? Buffer.alloc(0),
    });
    return { ok: true };
  }
}
