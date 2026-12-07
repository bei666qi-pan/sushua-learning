import { iosAppleAssociation } from '@/features/auth/qq-apple-association';

export const dynamic = 'force-dynamic';
export function GET() {
  const association = iosAppleAssociation(process.env);
  if (!association) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return Response.json(association, { headers: { 'Cache-Control': 'public, max-age=300' } });
}
