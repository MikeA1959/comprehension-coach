import { NextResponse } from 'next/server';
import { getUserFromRequest } from '@/lib/session';
import { stripe } from '@/lib/stripe';

// Lets an already-subscribed user manage or cancel their subscription via
// Stripe's hosted Customer Portal, rather than us building billing-management
// UI ourselves.
export async function POST(request) {
  if (!stripe) {
    return NextResponse.json({ error: 'Billing is not configured yet.' }, { status: 500 });
  }

  const user = await getUserFromRequest(request);
  if (!user || !user.stripeCustomerId) {
    return NextResponse.json({ error: 'No billing account found.' }, { status: 400 });
  }

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

  try {
    const session = await stripe.billingPortal.sessions.create({
      customer: user.stripeCustomerId,
      return_url: appUrl,
    });
    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error('portal error:', err);
    return NextResponse.json({ error: err.message || 'Could not open billing portal.' }, { status: 500 });
  }
}
