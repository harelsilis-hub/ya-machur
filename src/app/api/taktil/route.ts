import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// TAKTIL: the morning lock, separate from ya-machur study sessions.
// GET /api/taktil?userId=...&on=1  -> lock   (06:30 automation / Action Button)
// GET /api/taktil?userId=...&on=0  -> unlock (NFC sticker automation)
// GET /api/taktil?userId=...       -> read the current TAKTIL state
// It lives in its own table (taktil_state). /api/status reports locked if TAKTIL OR a study session is on.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const userId = searchParams.get('userId') || '';
  const on = searchParams.get('on');
  const headers = { 'Cache-Control': 'no-store, max-age=0' };

  if (!UUID.test(userId)) {
    return NextResponse.json({ error: 'Missing or invalid userId' }, { status: 400, headers });
  }

  if (on === '1' || on === '0') {
    const { data, error } = await supabase.rpc('taktil_set', { p_user: userId, p_on: on === '1' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
    return NextResponse.json({ taktil: data === true }, { headers });
  }

  const { data, error } = await supabase.rpc('taktil_get', { p_user: userId });
  if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
  return NextResponse.json({ taktil: data === true }, { headers });
}
