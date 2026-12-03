import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// TAKTIL: the morning lock, separate from ya-machur study sessions.
// GET /api/taktil?userId=...&on=1    -> lock   (06:30 automation / "Lock now"); ignored while away
// GET /api/taktil?userId=...&on=0    -> unlock (NFC sticker automation)
// GET /api/taktil?userId=...&away=1  -> "not home": lock off, and lock requests are ignored
// GET /api/taktil?userId=...&away=0  -> back home: lock requests work again
// GET /api/taktil?userId=...         -> read { taktil, away }
// It lives in its own table (taktil_state). /api/status reports locked if TAKTIL OR a study session is on.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Info = { taktil: boolean; away: boolean };

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const userId = searchParams.get('userId') || '';
  const on = searchParams.get('on');
  const away = searchParams.get('away');
  const headers = { 'Cache-Control': 'no-store, max-age=0' };

  if (!UUID.test(userId)) {
    return NextResponse.json({ error: 'Missing or invalid userId' }, { status: 400, headers });
  }

  if (away === '1' || away === '0') {
    const { data, error } = await supabase.rpc('taktil_away', { p_user: userId, p_away: away === '1' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
    return NextResponse.json(data as Info, { headers });
  }

  if (on === '1' || on === '0') {
    const { error } = await supabase.rpc('taktil_set', { p_user: userId, p_on: on === '1' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
  }

  const { data, error } = await supabase.rpc('taktil_info', { p_user: userId });
  if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
  return NextResponse.json(data as Info, { headers });
}
