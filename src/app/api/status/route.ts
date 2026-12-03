import { NextResponse } from 'next/server';
import { getSupabaseServer } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const userId = searchParams.get('userId');

  if (!userId) {
    return NextResponse.json({ isActive: false, error: 'Authorization: Missing userId query' }, { status: 400 });
  }

  const supabase = getSupabaseServer(req);

  const { data: settings } = await supabase
    .from('settings')
    .select('*')
    .eq('user_id', userId)
    .single();

  // TAKTIL morning lock (separate table, separate logic): if it's on, the phone is locked regardless of study state.
  const { data: taktilOn } = await supabase.rpc('taktil_get', { p_user: userId });
  if (taktilOn === true) {
    return NextResponse.json({ isActive: true }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
  }

  if (!settings) {
    return NextResponse.json({ isActive: false }, { headers: { 'Cache-Control': 'no-store' } });
  }

  // Calculate dynamic active state based on backend end_time
  // This allows the iPhone check to perfectly align precisely without backend interval engine loop running
  let isActive = false;
  
  if (settings.is_active && settings.session_phase === 'work' && !settings.session_paused_at) {
    if (settings.session_end_time) {
      // Running focus block
      isActive = Date.now() < Number(settings.session_end_time);
    } else {
      // Open-ended modes stay active; timed modes with no end time are waiting for Start
      isActive = settings.session_mode !== 'pomodoro' && settings.session_mode !== 'tamagotchi_pomodoro';
    }
  }

  return NextResponse.json(
    { isActive },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } }
  );
}
