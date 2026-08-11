import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';
import { getUserFromRequest } from '@/lib/session';
import { stripe } from '@/lib/stripe';

export async function POST(request) {
  try {
    if (!stripe) {
      return NextResponse.json(
        { error: 'Billing is not configured yet - add STRIPE_SECRET_KEY to .env.local.' },
        { status: 500 },
      );
    }
    if (!process.env.STRIPE_PRICE_ID) {
      return NextResponse.json(
        { error: 'Billing is not configured yet - add STRIPE_PRICE_ID to .env.local.' },
        { status: 500 },
      );
    }

    const user = await getUserFromRequest(request);
    if (!user) {
      return NextResponse.json({ error: 'Please log in first.' }, { status: 401 });
    }

    let customerId = user.stripeCustomerId;
    if (!customerId) {
      const customer = await stripe.customers.create({ email: user.email });
      customerId = customer.id;
      await prisma.user.update({ where: { id: user.id }, data: { stripeCustomerId: customerId } });
    }

    const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: process.env.STRIPE_PRICE_ID, quantity: 1 }],
      success_url: `${appUrl}/?checkout=success`,
      cancel_url: `${appUrl}/?checkout=cancelled`,
      client_reference_id: user.id,
    });

    return NextResponse.json({ url: session.url });
  } catch (err) {
    console.error('checkout error:', err);
    return NextResponse.json({ error: err.message || 'Could not start checkout.' }, { status: 500 });
  }
}
