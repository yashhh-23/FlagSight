import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET() {
  return NextResponse.json({
    environmentKey: process.env.NEXT_PUBLIC_FLAGSMITH_ENVIRONMENT_KEY || '',
    apiUrl: process.env.NEXT_PUBLIC_FLAGSMITH_API_URL || 'http://localhost:8000/api/v1',
  });
}
