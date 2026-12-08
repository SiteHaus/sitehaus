import { Inject, Injectable, Logger } from '@nestjs/common';
import { type ConfigType } from '@nestjs/config';
import Stripe from 'stripe';
import stripeConfig from 'src/conf/stripe.config';

@Injectable()
export class StripeService {
  private readonly logger = new Logger(StripeService.name);
  readonly client: Stripe;
  readonly dashboardUrl: string;
  private readonly webhookSecret: string;

  constructor(
    @Inject(stripeConfig.KEY)
    private readonly config: ConfigType<typeof stripeConfig>,
  ) {
    this.client = new Stripe(config.secretKey, {
      apiVersion: '2026-01-28.clover',
    });
    this.webhookSecret = config.webhookSecret;
    this.dashboardUrl = config.dashboardUrl;
    if (!this.webhookConfigured) {
      this.logger.warn(
        'STRIPE_WEBHOOK_SECRET is not set: /stripe/webhook will reject every request',
      );
    }
  }

  /** False when no webhook signing secret is configured (fail closed). */
  get webhookConfigured(): boolean {
    return this.webhookSecret.length > 0;
  }

  constructEvent(payload: Buffer, signature: string): Stripe.Event {
    // Never verify against an empty secret: anyone could compute that HMAC.
    if (!this.webhookConfigured) {
      throw new Error('Stripe webhook secret is not configured');
    }
    return this.client.webhooks.constructEvent(
      payload,
      signature,
      this.webhookSecret,
    );
  }

  async getOrCreateCustomer(
    clientId: string,
    name: string,
    email?: string,
  ): Promise<Stripe.Customer> {
    const existing = await this.client.customers.search({
      query: `metadata['clientId']:'${clientId}'`,
    });
    if (existing.data.length > 0) return existing.data[0] as Stripe.Customer;

    return this.client.customers.create({
      name,
      ...(email ? { email } : {}),
      metadata: { clientId },
    });
  }

  async createPortalSession(
    stripeCustomerId: string,
    returnUrl: string,
  ): Promise<string> {
    const session = await this.client.billingPortal.sessions.create({
      customer: stripeCustomerId,
      return_url: returnUrl,
    });
    return session.url;
  }

  async createSubscription(
    stripeCustomerId: string,
    amountCents: number,
    intervalMonths: number,
    productName: string,
  ): Promise<Stripe.Subscription> {
    const product = await this.client.products.create({ name: productName });

    return this.client.subscriptions.create({
      customer: stripeCustomerId,
      items: [
        {
          price_data: {
            currency: 'usd',
            product: product.id,
            recurring: { interval: 'month', interval_count: intervalMonths },
            unit_amount: amountCents,
          },
        },
      ],
      collection_method: 'send_invoice',
      days_until_due: 30,
      expand: ['latest_invoice'],
    });
  }

  async createOneTimeInvoice(
    stripeCustomerId: string,
    amountCents: number,
    description: string,
  ): Promise<Stripe.Invoice> {
    // Create the invoice first with 'exclude' so only explicitly attached items
    // are included — prevents pulling in unrelated pending items from other invoices.
    const invoice = await this.client.invoices.create({
      customer: stripeCustomerId,
      auto_advance: false,
      pending_invoice_items_behavior: 'exclude',
    });

    await this.client.invoiceItems.create({
      customer: stripeCustomerId,
      amount: amountCents,
      currency: 'usd',
      description,
      invoice: invoice.id,
    });

    return this.client.invoices.finalizeInvoice(invoice.id);
  }
}
