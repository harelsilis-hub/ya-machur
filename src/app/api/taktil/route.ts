import { NextResponse } from 'next/server';
import { supabase } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

// TAKTIL: the morning lock, separate from ya-machur study sessions.
// GET /api/taktil?userId=...&on=1              -> lock   (06:30 automation / "Lock now")
// GET /api/taktil?userId=...&on=0              -> unlock (NFC sticker, or the away-from-home button)
// GET /api/taktil?userId=...&home=32.08,34.78  -> save home location
// GET /api/taktil?userId=...                   -> read { taktil, home }
// It lives in its own table (taktil_state). /api/status reports locked if TAKTIL OR a study session is on.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Info = { taktil: boolean; home: { lat: number; lng: number } | null };

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const userId = searchParams.get('userId') || '';
  const on = searchParams.get('on');
  const home = searchParams.get('home');
  const headers = { 'Cache-Control': 'no-store, max-age=0' };

  if (!UUID.test(userId)) {
    return NextResponse.json({ error: 'Missing or invalid userId' }, { status: 400, headers });
  }

  if (home) {
    const [lat, lng] = home.split(',').map(Number);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
      return NextResponse.json({ error: 'Invalid home' }, { status: 400, headers });
    }
    const { error } = await supabase.rpc('taktil_set_home', { p_user: userId, p_lat: lat, p_lng: lng });
    if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
  }

  if (on === '1' || on === '0') {
    const { error } = await supabase.rpc('taktil_set', { p_user: userId, p_on: on === '1' });
    if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
  }

  const { data, error } = await supabase.rpc('taktil_info', { p_user: userId });
  if (error) return NextResponse.json({ error: error.message }, { status: 500, headers });
  return NextResponse.json(data as Info, { headers });
}
