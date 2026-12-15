'use client';

import {
  BILLING_INTERVALS,
  type BillingDto,
  type BillingInterval,
  type CheckoutInput,
  type PlanOfferDto,
  type PriceDto,
  type SubscriptionDto,
} from '@qa/core';
import { CheckIcon, CreditCardIcon, TriangleAlertIcon } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChoiceBar } from '@/components/common/choice-bar';
import { ErrorState, LoadingRows } from '@/components/common/query-state';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useBilling, useBillingPage, useConfirmCheckout } from '@/lib/api/billing';
import { formatDate } from '@/lib/format';
import { errorMessage } from '@/lib/forms';
import { useActiveOrg } from '@/lib/org-context';
import { coverageOf, formatPrice } from '@/lib/plans';

const EVERY: Record<BillingInterval, string> = { month: 'a month', year: 'a year' };
const PAID: Record<BillingInterval, string> = { month: 'Monthly', year: 'Yearly' };

const isRunning = (subscription: SubscriptionDto | null): subscription is SubscriptionDto =>
  subscription !== null && subscription.status !== 'ENDED';

/** Applies a finished payment once, when the provider's page sent the browser back here. */
function useReturnFromCheckout(): boolean {
  const checkoutId = useSearchParams().get('checkout');
  const router = useRouter();
  const confirm = useConfirmCheckout();
  const handled = useRef(false);
  useEffect(() => {
    if (!checkoutId || handled.current) {
      return;
    }
    handled.current = true;
    confirm
      .mutateAsync(checkoutId)
      .then(({ subscription }) =>
        isRunning(subscription)
          ? toast.success(`This workspace is on ${subscription.planName} now`)
          : toast.info(
              'The payment is being processed. The plan changes as soon as it is through.',
            ),
      )
      .catch((error: unknown) => toast.error(errorMessage(error)))
      .finally(() => router.replace('/settings/plan'));
  }, [checkoutId, confirm, router]);
  return checkoutId !== null;
}

/** Opens a page of the payment provider; says so when that fails. */
function useOpenPage() {
  const page = useBillingPage();
  return {
    // Also once the page is known: the browser is on its way there.
    opening: page.isPending || page.isSuccess,
    open: (target: CheckoutInput | 'change-plan' | 'manage') =>
      page.mutate(target, { onError: (error) => toast.error(errorMessage(error)) }),
  };
}

/** What it costs and what happens next. */
function terms({ status, price, periodEnd, endsAt }: SubscriptionDto): string {
  const cost = price ? `${formatPrice(price)} ${EVERY[price.interval]}` : null;
  if (endsAt) {
    return `Cancelled: runs until ${formatDate(endsAt)}, nothing is charged after that`;
  }
  if (status === 'TRIAL' && periodEnd) {
    return `Free until ${formatDate(periodEnd)}${cost ? `, then ${cost}` : ''}`;
  }
  const renewal = status === 'ACTIVE' && periodEnd ? `renews on ${formatDate(periodEnd)}` : null;
  return [cost, renewal].filter(Boolean).join(', ');
}

function Subscription({ subscription }: { subscription: SubscriptionDto }) {
  const { can } = useActiveOrg();
  const { open, opening } = useOpenPage();
  return (
    <div className="space-y-4">
      {subscription.status === 'PAST_DUE' ? (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>The last payment didn’t go through</AlertTitle>
          <AlertDescription>
            It is tried again over the next days. Check the payment method to keep the plan.
          </AlertDescription>
        </Alert>
      ) : null}
      <div>
        <p className="text-lg font-semibold">{subscription.planName}</p>
        <p className="text-sm text-muted-foreground">{terms(subscription)}</p>
      </div>
      {can('OWNER') ? (
        <div className="flex flex-wrap gap-2">
          {subscription.endsAt ? null : (
            <Button disabled={opening} onClick={() => open('change-plan')}>
              Change plan
            </Button>
          )}
          <Button variant="outline" disabled={opening} onClick={() => open('manage')}>
            {subscription.endsAt ? 'Invoices or renew' : 'Invoices, payment method or cancel'}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Only an owner of this workspace can change it.
        </p>
      )}
    </div>
  );
}

function Offer({
  offer: { plan },
  price,
  children,
}: {
  offer: PlanOfferDto;
  price: PriceDto;
  children: React.ReactNode;
}) {
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-4">
      <div>
        <h3 className="font-medium">{plan.name}</h3>
        <p>
          <span className="text-2xl font-semibold">{formatPrice(price)}</span>{' '}
          <span className="text-sm text-muted-foreground">{EVERY[price.interval]}</span>
        </p>
      </div>
      <ul className="flex-1 space-y-1 text-sm">
        {coverageOf(plan).map((line) => (
          <li key={line} className="flex items-start gap-2">
            <CheckIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            {line}
          </li>
        ))}
      </ul>
      {children}
    </li>
  );
}

function Offers({ offers, trialDays }: Pick<BillingDto, 'offers' | 'trialDays'>) {
  const { can } = useActiveOrg();
  const { open, opening } = useOpenPage();
  const [chosen, setChosen] = useState<BillingInterval>('month');
  const intervals = BILLING_INTERVALS.filter((interval) =>
    offers.some(({ prices }) => prices.some((price) => price.interval === interval)),
  );
  const interval = intervals.includes(chosen) ? chosen : intervals[0];

  if (!interval) {
    return (
      <p className="text-sm text-muted-foreground">
        Plans can’t be shown right now. Try again in a few minutes.
      </p>
    );
  }
  return (
    <div className="space-y-4">
      {trialDays > 0 ? (
        <p className="text-sm">The first {trialDays} days are free. Cancel any time.</p>
      ) : null}
      {intervals.length > 1 ? (
        <ChoiceBar
          label="How to pay"
          options={intervals.map((each) => [each, PAID[each]] as const)}
          value={interval}
          onChange={setChosen}
        />
      ) : null}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {offers.map((offer) => {
          const price = offer.prices.find((each) => each.interval === interval);
          return price ? (
            <Offer key={offer.plan.id} offer={offer} price={price}>
              {can('OWNER') ? (
                <Button disabled={opening} onClick={() => open({ plan: offer.plan.id, interval })}>
                  Choose {offer.plan.name}
                </Button>
              ) : null}
            </Offer>
          ) : null;
        })}
      </ul>
      <p className="text-xs text-muted-foreground">
        {can('OWNER')
          ? 'You pay on our payment provider’s page, which also adds tax where it applies. Card details never reach this app.'
          : 'Only an owner of this workspace can choose a plan.'}
      </p>
    </div>
  );
}

/** Buying and managing the workspace's plan (P13-02); nothing where plans aren't sold. */
export function BillingCard() {
  const billing = useBilling();
  const returning = useReturnFromCheckout();
  const { data } = billing;
  if (!returning && (data ? !data.enabled : billing.isPending)) {
    return null;
  }
  const subscription = data?.subscription ?? null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CreditCardIcon className="size-4" />
          {isRunning(subscription) || returning ? 'Subscription' : 'Choose a plan'}
        </CardTitle>
        {subscription?.status === 'ENDED' && !returning ? (
          <CardDescription>
            The {subscription.planName} subscription ended. Everything in this workspace stays; pick
            a plan to go on.
          </CardDescription>
        ) : null}
      </CardHeader>
      <CardContent>
        {returning || billing.isPending ? (
          <LoadingRows rows={2} />
        ) : billing.isError ? (
          <ErrorState error={billing.error} onRetry={() => void billing.refetch()} />
        ) : isRunning(subscription) ? (
          <Subscription subscription={subscription} />
        ) : (
          <Offers offers={billing.data.offers} trialDays={billing.data.trialDays} />
        )}
      </CardContent>
    </Card>
  );
}
