import { NextResponse } from 'next/server';
import { getUserFromRequest } from '@/lib/session';

export async function GET(request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ user: null });
  }
  return NextResponse.json({
    user: { email: user.email, subscriptionStatus: user.subscriptionStatus },
  });
}
