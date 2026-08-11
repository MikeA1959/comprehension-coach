import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { stripe } from '@/lib/stripe';

// Stripe calls this endpoint directly (not the browser), so there's no
// session cookie here - the signature check IS the authentication. Route
// Handlers don't parse the body until you call .text()/.json(), so
// request.text() below gives the exact raw bytes Stripe signed, which is
// required for constructEvent to verify correctly.
export async function POST(request) {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    return NextResponse.json({ error: 'Webhook not configured.' }, { status: 500 });
  }

  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');

  let event;
  try {
    event = stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Stripe webhook signature verification failed:', err.message);
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 });
  }

  try {
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object;
        const data = {
          stripeCustomerId: session.customer,
          stripeSubscriptionId: session.subscription,
          subscriptionStatus: 'active',
        };
        if (session.client_reference_id) {
          await prisma.user
            .update({ where: { id: session.client_reference_id }, data })
            .catch((err) => console.error('Could not update user after checkout:', err));
        } else if (session.customer) {
          await prisma.user.updateMany({ where: { stripeCustomerId: session.customer }, data });
        }
        break;
      }

      case 'customer.subscription.updated':
      case 'customer.subscription.deleted': {
        const subscription = event.data.object;
        const status =
          subscription.status === 'active' || subscription.status === 'trialing'
            ? 'active'
            : subscription.status; // e.g. 'past_due', 'canceled', 'unpaid'

        await prisma.user.updateMany({
          where: { stripeCustomerId: subscription.customer },
          data: { subscriptionStatus: status, stripeSubscriptionId: subscription.id },
        });
        break;
      }

      default:
        break;
    }
  } catch (err) {
    // Log but still return 200 - a transient DB error shouldn't make Stripe
    // hammer this endpoint with retries for an event we've already logged.
    console.error('Stripe webhook handling error:', err);
  }

  return NextResponse.json({ received: true });
}
