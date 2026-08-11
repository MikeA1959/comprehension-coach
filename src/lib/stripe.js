import Stripe from 'stripe';

// STRIPE_SECRET_KEY isn't set until the user creates their own Stripe
// account and pastes their test key into .env.local - avoid crashing the
// whole app at import time (e.g. dev server startup) if it's missing yet;
// routes that need it check for its presence themselves and return a clear
// error instead.
export const stripe = process.env.STRIPE_SECRET_KEY
  ? new Stripe(process.env.STRIPE_SECRET_KEY)
  : null;
