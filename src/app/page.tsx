'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { supabase } from '@/lib/supabase';
import { DndContext, closestCenter, KeyboardSensor, PointerSensor, useSensor, useSensors, DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy, useSortable, arrayMove } from '@dnd-kit/sortable';
import { motion, AnimatePresence } from 'framer-motion';
import { CSS } from '@dnd-kit/utilities';
import type { User } from '@supabase/supabase-js';
import dynamic from 'next/dynamic';
import { getStage, stageProgress } from '@/lib/evolution';
import { effectiveNow, focusMsAt, isTimedMode, phaseDuration } from '@/lib/session';

// ─────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────

type Task = {
  id: string;
  name: string;
  completed: boolean;
  position?: number;
};

type Pet = {
  id: string;
  user_id: string;
  name: string;
  species: string;
  status: 'active' | 'retired';
  evolution_stage: string;
  current_xp: number;
  sessions_survived: number;
  created_at: string;
  retired_at?: string | null;
};

type ActiveSession = {
  taskId: string | null;
  taskName: string;
  mode: 'infinite' | 'pomodoro' | 'tamagotchi' | 'tamagotchi_pomodoro';
  phase: 'work' | 'break';
  endTime: number | null;   // null on a timed session = waiting for the user to press Start
  focusMs?: number;         // focus banked from completed work phases (synced via server)
  startedAt?: number | null;
  pausedAt?: number | null; // set while paused (clock frozen at this moment)
};

type HonorModalState = 'hidden' | 'asking' | 'focused_success' | 'broke_death' | 'retired' | 'evolved';

// ─────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────

const ThreePet = dynamic(() => import('@/components/ThreePet'), { ssr: false });

// Soft three-note chime synthesized with Web Audio (no asset needed).
let audioCtx: AudioContext | null = null;
function getAudioCtx(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (!audioCtx) {
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    audioCtx = new Ctor();
  }
  return audioCtx;
}
let lastChime = 0;
function playChime() {
  const nowMs = Date.now();
  if (nowMs - lastChime < 3000) return; // dedupe tick + phase-change triggers
  lastChime = nowMs;
  try {
    const ctx = getAudioCtx();
    if (!ctx) return;
    if (ctx.state === 'suspended') void ctx.resume();
    const t0 = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, i) => { // C5 E5 G5
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = t0 + i * 0.22;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.5, start + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 1.2);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 1.3);
    });
  } catch { /* audio unavailable */ }
}

// Small thumbnails (hall of fame) use a flat image; everything bigger gets the live 3D dragon.
function getPetImage(pet: Pet | null | undefined): string {
  const lvl = getStage(pet?.current_xp ?? 0).level;
  return lvl === 1 ? '/pets/dragon_egg.svg' : lvl < 6 ? '/pets/dragon_baby.svg' : '/pets/dragon_adult.svg';
}

const XP_PER_SECOND = 1 / 6;       // 1 XP every 6 s of focus
const MAX_SESSION_AGE_MS = 24 * 60 * 60 * 1000;
const sessionStartKey = (userId: string) => `ym_session_start_${userId}`;

function readSessionStart(userId: string): number | null {
  try {
    const raw = Number(localStorage.getItem(sessionStartKey(userId)));
    const age = Date.now() - raw;
    return raw > 0 && age >= 0 && age < MAX_SESSION_AGE_MS ? raw : null;
  } catch { return null; }
}
function writeSessionStart(userId: string, t: number | null) {
  try {
    if (t === null) localStorage.removeItem(sessionStartKey(userId));
    else localStorage.setItem(sessionStartKey(userId), String(t));
  } catch { /* storage unavailable */ }
}
const xpForElapsed = (ms: number) => Math.floor(Math.max(0, ms) * XP_PER_SECOND / 1000);

// If the DB migration adding session_started_at hasn't run, fall back to a per-device start time.
function normalizeSession(s: ActiveSession | null, userId: string): ActiveSession | null {
  if (!s || s.startedAt || s.mode !== 'tamagotchi') return s;
  const startedAt = readSessionStart(userId) ?? Date.now();
  writeSessionStart(userId, startedAt);
  return { ...s, startedAt };
}

// Deterministic "random" spread so render stays pure and sparkles don't jump on re-render
const spread = (i: number, mod: number) => ((i * 37 + 11) % mod) / mod;

function PetDisplay({ pet, size = 80, className = '', isHappy = false, isDead = false, showShadow = true }: { pet: Pet | null | undefined; size?: number; className?: string; isHappy?: boolean; isDead?: boolean; showShadow?: boolean }) {
  const isEgg = getStage(pet?.current_xp ?? 0).level === 1;
  const use3D = size >= 100;
  
  return (
    <div className={`relative flex flex-col items-center justify-center ${className}`} style={{ width: size, height: size + 10 }}>
      {/* Dynamic Shadow */}
      {showShadow && (
        <motion.div 
          className="absolute bottom-0 w-[60%] h-2 bg-black/10 rounded-[100%] blur-[2px]"
          animate={{ 
            scale: isDead ? 1 : [1, 0.8, 1],
            opacity: isDead ? 0.2 : [0.15, 0.05, 0.15],
            x: "-50%"
          }}
          style={{ left: "50%" }}
          transition={{ repeat: Infinity, duration: 3, ease: "easeInOut" }}
        />
      )}
      
      {/* Pet Image with Squash & Stretch */}
      <motion.div
        animate={isDead ? {
          y: [0, 5, 0],
          rotate: [0, 2, 0],
          filter: "grayscale(1) opacity(0.8)"
        } : {
          y: isHappy ? [0, -25, 0] : [0, -10, 0],
          scaleX: isHappy ? [1, 0.9, 1.1, 1] : [1, 1.02, 1],
          scaleY: isHappy ? [1, 1.2, 0.9, 1] : [1, 0.98, 1],
          rotate: isEgg ? [0, -3, 3, 0] : [0, 1, -1, 0]
        }}
        transition={{ 
          repeat: Infinity, 
          duration: isHappy ? 0.6 : 3, 
          ease: isHappy ? "easeOut" : "easeInOut" 
        }}
        whileHover={{ scale: 1.1, rotate: isEgg ? 10 : 5 }}
        whileTap={{ scale: 0.9, scaleY: 0.8 }}
        className="relative z-10 cursor-pointer"
      >
        {use3D ? (
          <div style={{ width: size, height: size }}>
            <ThreePet xp={pet?.current_xp ?? 0} isHappy={isHappy} isDead={isDead} />
          </div>
        ) : (
          <Image unoptimized
            src={getPetImage(pet)} 
            alt={pet?.name ?? 'Pet'} 
            width={size} 
            height={size} 
            className="object-contain drop-shadow-2xl"
            priority
          />
        )}
      </motion.div>
      
      {/* Sparkle Particles for Happiness */}
      <AnimatePresence>
        {isHappy && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 pointer-events-none"
          >
            {[...Array(6)].map((_, i) => (
              <motion.div
                key={i}
                initial={{ scale: 0, x: 0, y: 0, opacity: 0 }}
                animate={{ 
                  scale: [0, 1, 0],
                  opacity: [0, 1, 0],
                  x: (spread(i, 97) - 0.5) * size * 1.5,
                  y: -spread(i + 3, 89) * size - 20,
                }}
                transition={{ 
                  repeat: Infinity, 
                  duration: 1.5, 
                  delay: i * 0.3,
                  ease: "easeOut"
                }}
                className="absolute left-1/2 top-1/2 text-yellow-400"
                style={{ fontSize: size / 4 }}
              >
                {['✨', '⭐', '❤️'][i % 3]}
              </motion.div>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function formatElapsed(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, '0')}m ${s.toString().padStart(2, '0')}s`;
  return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

// ─────────────────────────────────────────────
// Auth Page
// ─────────────────────────────────────────────

function AuthPage() {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSuccessMsg('');
    if (mode === 'signup' && (!email || password.length < 6)) {
      setErrorMsg('Email is required and Password must be at least 6 characters.');
      return;
    }
    if (mode === 'signup' && password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setLoading(true);
    setErrorMsg('');

    if (mode === 'login') {
      const { error } = await supabase.auth.signInWithPassword({ email, password });
      if (error) setErrorMsg(error.message);
    } else {
      const { error } = await supabase.auth.signUp({ email, password });
      if (error) setErrorMsg(error.message);
      else {
        setSuccessMsg('Account created. You can now sign in.');
        setMode('login');
        setPassword('');
        setConfirmPassword('');
      }
    }
    setLoading(false);
  };

  return (
    <main className="flex min-h-screen items-center justify-center p-6 bg-glass-scene text-white transition-all duration-1000">
      <div className="w-full max-w-sm flex flex-col items-center glass-card p-8 glow-purple-sm">
        <Image
          src="/logo.png"
          priority
          alt="Ya Machur"
          width={80}
          height={80}
          className={`mb-6 rounded-2xl transition-all duration-500 ${mode === 'signup' ? 'glow-purple' : 'glow-purple-sm'}`}
        />
        <h1 className="text-3xl font-black tracking-tight mb-2 gradient-text">Ya Machur</h1>
        <p className={`font-bold text-sm mb-8 transition-colors text-neutral-400`}>
          {mode === 'login' ? 'Sign in to your account' : 'Create your account'}
        </p>

        {errorMsg && (
          <div className="bg-red-500/10 border border-red-500/30 text-red-400 p-3 rounded-xl mb-6 text-sm w-full text-center">
            {errorMsg}
          </div>
        )}
        {successMsg && (
          <div className="bg-glass-cyan/10 border border-glass-cyan/30 text-glass-cyan p-3 rounded-xl mb-6 text-sm w-full text-center font-bold">
            {successMsg}
          </div>
        )}

        <form onSubmit={handleSubmit} className="w-full flex flex-col gap-4">
          <input
            type="email"
            placeholder="Email address"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full glass-input px-4 py-3"
          />
          <input
            type="password"
            placeholder={mode === 'signup' ? 'Create Password (min 6)' : 'Password'}
            required
            minLength={6}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full glass-input px-4 py-3"
          />
          {mode === 'signup' && (
            <input
              type="password"
              placeholder="Confirm Password"
              required
              minLength={6}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              className="w-full glass-input px-4 py-3"
            />
          )}
          <button
            type="submit"
            disabled={loading}
            className="w-full font-bold py-4 mt-2 rounded-xl transition-all btn-primary text-white disabled:opacity-50 text-sm"
          >
            {loading ? 'Please wait…' : (mode === 'login' ? 'Sign in' : 'Create account')}
          </button>
        </form>

        <button
          type="button"
          onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setErrorMsg(''); setSuccessMsg(''); setConfirmPassword(''); }}
          disabled={loading}
          className="mt-6 text-neutral-400 hover:text-white font-medium text-sm transition-colors"
        >
          {mode === 'login' ? 'Create an account' : '← Back to sign in'}
        </button>
      </div>
    </main>
  );
}

// ─────────────────────────────────────────────
// Sortable Task Item
// ─────────────────────────────────────────────

function SortableTaskItem({ task, action }: { task: Task; action: (p: { action: string; taskId?: string; mode?: string }) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  const style = { transform: CSS.Transform.toString(transform), transition, zIndex: isDragging ? 2 : 1 };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`group glass-card p-4 md:p-5 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 transition-all duration-300 ${isDragging ? 'opacity-90 glow-purple scale-[1.02]' : 'glass-card-hover'}`}
    >
      <div className="flex items-center gap-3 w-full min-w-0">
        <button {...attributes} {...listeners} className="cursor-grab hover:text-white text-neutral-500 p-2 touch-none shrink-0" title="Drag to reorder">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
            <path d="M4 4h2v2H4zM4 9h2v2H4zM8 4h2v2H8zM8 9h2v2H8zM12 4h2v2h-2zM12 9h2v2h-2z" />
          </svg>
        </button>
        <span className="text-lg font-semibold truncate pr-3 text-white/90">{task.name}</span>
      </div>
      <div className="flex items-center gap-2 md:gap-3 shrink-0 self-end md:self-auto">
        <button onClick={() => action({ action: 'toggle_task', taskId: task.id })} className="text-glass-cyan hover:text-white transition-colors p-2 text-2xl leading-none px-3 drop-shadow-[0_0_8px_rgba(6,182,212,0.5)]" title="Mark Done">✓</button>
        <button onClick={() => action({ action: 'delete_task', taskId: task.id })} className="text-neutral-500 hover:text-red-400 transition-colors p-2 text-2xl leading-none px-3" title="Delete">&times;</button>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// XP Progress Bar
// ─────────────────────────────────────────────

function XPBar({ pet, potentialXp = 0 }: { pet?: Pet | null; potentialXp?: number }) {
  const displayXp = (pet?.current_xp ?? 0) + potentialXp;
  const { stage, next, max, pct, isFinal } = stageProgress(displayXp);
  const label = isFinal ? `Retire at ${max.toLocaleString()} XP` : `Lv ${stage.level} → ${next!.name} at ${max.toLocaleString()} XP`;

  return (
    <div className="w-full">
      <div className="flex justify-between text-xs text-neutral-400 font-bold uppercase tracking-widest mb-2">
        <span>{displayXp.toLocaleString()} XP total</span>
        <span>{label}</span>
      </div>
      <div className="xp-bar-track w-full">
        <div
          className="xp-bar-fill"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Pet Card (Hall of Fame)
// ─────────────────────────────────────────────

function PetHallCard({ pet }: { pet: Pet }) {
  return (
    <div className="glass-card p-4 flex flex-col items-center gap-2 text-center glass-card-hover">
      <PetDisplay pet={pet} size={64} showShadow={false} />
      <div className="font-black text-sm">{pet.name}</div>
      <div className="text-xs text-neutral-400">{pet.current_xp.toLocaleString()} XP · {pet.sessions_survived} sessions</div>
      <div className="text-xs text-neutral-400 font-medium">Retired</div>
    </div>
  );
}

// ─────────────────────────────────────────────
// TAKTIL card: lock the phone from here; only the NFC sticker unlocks it
// ─────────────────────────────────────────────

type TaktilHome = { lat: number; lng: number } | null;
type TaktilWhere = 'checking' | 'home' | 'away' | 'unknown';

const HOME_RADIUS_M = 300;     // within this you're "home": use the sticker
const MAX_ACCURACY_M = 1000;   // worse than this = location not trusted

function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000, rad = (d: number) => d * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function getPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('no geolocation'));
    navigator.geolocation.getCurrentPosition(resolve, reject, { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  });
}

function TaktilCard({ userId }: { userId: string }) {
  const [state, setState] = useState<{ taktil: boolean; home: TaktilHome } | null>(null);
  const [where, setWhere] = useState<TaktilWhere>('checking');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [hold, setHold] = useState(0); // 0..1 progress of the hold-to-unlock fallback
  const holdTimer = useRef<ReturnType<typeof setInterval> | null>(null);

  const call = useCallback(async (query = '') => {
    try {
      const res = await fetch(`/api/taktil?userId=${userId}${query}`, { cache: 'no-store' });
      if (res.ok) {
        const d = await res.json();
        setState({ taktil: d.taktil === true, home: d.home ?? null });
      }
    } catch { /* offline: keep last state */ }
  }, [userId]);

  useEffect(() => {
    call();
    const tick = () => { if (!document.hidden) call(); };
    const interval = setInterval(tick, 5000);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick); };
  }, [call]);

  // Where am I? Only matters while locked.
  const locate = useCallback(async () => {
    if (!state?.home) { setWhere('unknown'); return; }
    setWhere('checking');
    try {
      const p = await getPosition();
      if (p.coords.accuracy > MAX_ACCURACY_M) { setWhere('unknown'); return; }
      const d = distanceM(state.home, { lat: p.coords.latitude, lng: p.coords.longitude });
      // Away only when you're clearly outside home, even counting the GPS error.
      setWhere(d - p.coords.accuracy > HOME_RADIUS_M ? 'away' : 'home');
    } catch { setWhere('unknown'); }
  }, [state?.home]);

  const locked = state?.taktil === true;
  useEffect(() => { if (locked) locate(); }, [locked, locate]);

  const run = async (query: string) => { setBusy(true); try { await call(query); } finally { setBusy(false); } };

  const saveHome = async () => {
    setBusy(true); setNote('');
    try {
      const p = await getPosition();
      if (p.coords.accuracy > MAX_ACCURACY_M) { setNote('המיקום לא מדויק מספיק. נסה שוב ליד חלון.'); return; }
      await call(`&home=${p.coords.latitude.toFixed(6)},${p.coords.longitude.toFixed(6)}`);
      setNote('✓ הבית נשמר.');
    } catch { setNote('אין גישה למיקום. אשר גישה למיקום בהגדרות הדפדפן.'); }
    finally { setBusy(false); }
  };

  // Fallback when location can't be trusted: hold the button for 5 seconds.
  const startHold = () => {
    if (holdTimer.current) return;
    const t0 = Date.now();
    holdTimer.current = setInterval(() => {
      const p = Math.min(1, (Date.now() - t0) / 5000);
      setHold(p);
      if (p >= 1) { stopHold(); run('&on=0'); }
    }, 50);
  };
  const stopHold = () => { if (holdTimer.current) clearInterval(holdTimer.current); holdTimer.current = null; setHold(0); };
  useEffect(() => () => { if (holdTimer.current) clearInterval(holdTimer.current); }, []);

  const icon = !locked ? '🧱' : where === 'away' ? '🧭' : '🔒';
  const text = !state ? 'בודק…'
    : !locked ? 'נעילת הבוקר כבויה. אפשר לנעול את הטלפון עד שתלך למדבקה.'
    : where === 'checking' ? 'הטלפון נעול. בודק איפה אתה…'
    : where === 'home' ? 'הטלפון נעול ואתה בבית. רק המדבקה פותחת אותו.'
    : where === 'away' ? 'הטלפון נעול, ואתה לא בבית. אפשר לפתוח מכאן.'
    : !state.home ? 'הטלפון נעול. עוד לא שמרת איפה הבית, אז אי אפשר לדעת אם אתה בבית.'
    : 'הטלפון נעול. לא הצלחתי לזהות את המיקום.';

  return (
    <div dir="rtl" className={`mb-8 glass-card p-5 flex flex-col gap-4 transition-all ${locked ? 'border-orange-400/40' : ''}`}>
      <div className="flex flex-col sm:flex-row items-center gap-4 text-center sm:text-right">
        <div className={`shrink-0 w-14 h-14 rounded-2xl flex items-center justify-center text-2xl ${locked ? 'bg-orange-500/20' : 'bg-white/5'}`}>{icon}</div>
        <div className="flex-1">
          <div className="font-black text-lg tracking-wide">TAKTIL</div>
          <div className="text-sm text-neutral-400">{text}</div>
        </div>
        {state && (
          <div className="shrink-0 flex flex-col items-center gap-2">
            {!locked && (
              <button onClick={() => run('&on=1')} disabled={busy} className="btn-primary px-5 py-3 rounded-xl text-sm font-bold text-white disabled:opacity-50">
                {busy ? 'נועל…' : 'לנעול עכשיו'}
              </button>
            )}
            {locked && where === 'home' && (
              <div className="glass-card px-4 py-3 rounded-xl text-sm font-bold text-orange-300">לך למדבקה</div>
            )}
            {locked && where === 'away' && (
              <button onClick={() => run('&on=0')} disabled={busy} className="btn-primary px-5 py-3 rounded-xl text-sm font-bold text-white disabled:opacity-50">
                {busy ? 'פותח…' : '🔓 פתח נעילה'}
              </button>
            )}
            {locked && where === 'unknown' && (
              <button
                onPointerDown={startHold} onPointerUp={stopHold} onPointerLeave={stopHold} onPointerCancel={stopHold}
                onContextMenu={e => e.preventDefault()}
                disabled={busy}
                className="relative overflow-hidden btn-secondary px-5 py-3 rounded-xl text-sm font-bold disabled:opacity-50 select-none touch-none"
              >
                <span className="absolute inset-y-0 right-0 bg-orange-500/30" style={{ width: `${hold * 100}%` }} />
                <span className="relative">{hold > 0 ? 'ממשיך להחזיק…' : '🔓 החזק 5 שניות לפתיחה'}</span>
              </button>
            )}
            {locked && where !== 'checking' && (
              <button onClick={locate} className="text-xs text-neutral-500 hover:text-white">📍 בדוק מיקום שוב</button>
            )}
          </div>
        )}
      </div>
      {state && (
        <div className="flex flex-wrap items-center justify-center sm:justify-start gap-3 text-xs text-neutral-500 border-t border-white/10 pt-3">
          <span>{state.home ? '🏠 הבית שמור' : '🏠 הבית עוד לא שמור'}</span>
          <button onClick={saveHome} disabled={busy} className="text-glass-cyan hover:text-white font-bold disabled:opacity-50">
            {state.home ? 'עדכן: אני בבית עכשיו' : 'שמור: אני בבית עכשיו'}
          </button>
          {note && <span className="text-neutral-300">{note}</span>}
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────
// Honor Modal
// ─────────────────────────────────────────────

function HonorModal({
  modalState,
  potentialXP,
  activePet,
  onFocused,
  onBroke,
  resolving,
}: {
  modalState: HonorModalState;
  potentialXP: number;
  activePet: Pet | null;
  onFocused: () => void;
  onBroke: () => void;
  resolving: boolean;
}) {
  if (modalState === 'hidden') return null;

  if (modalState === 'broke_death') {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black screen-death select-none">
        <div className="animate-grave-drop text-center space-y-4">
          <div className="text-8xl md:text-[10rem]">🪦</div>
          <div className="font-black text-2xl md:text-4xl text-neutral-400 tracking-tight">
            {activePet?.name ?? 'Your Pet'} has fallen.
          </div>
          <div className="text-neutral-600 text-sm uppercase tracking-widest font-bold">
            A new companion is on the way.
          </div>
        </div>
      </div>
    );
  }

  if (modalState === 'evolved') {
    const stage = getStage(activePet?.current_xp ?? 0);
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/90 backdrop-blur-sm select-none text-center">
        <div className="animate-evolve space-y-6">
          <div className="flex justify-center"><PetDisplay pet={activePet} size={160} isHappy={true} /></div>
          <div className="font-black text-3xl md:text-5xl text-brand-neon uppercase">Evolved</div>
          <div className="text-neutral-400 font-bold uppercase tracking-widest px-4">
            {activePet?.name} is now a {stage.name} · Lv {stage.level}
          </div>
        </div>
      </div>
    );
  }

  if (modalState === 'retired') {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/90 backdrop-blur-sm select-none">
        <div className="animate-evolve text-center space-y-6">
          <div className="text-8xl md:text-[10rem]">🏆</div>
          <div className="font-black text-3xl md:text-5xl text-yellow-400">Retired with honors</div>
          <div className="text-neutral-300 font-bold text-xl">{activePet?.name} has reached the top level.</div>
          <div className="text-neutral-500 text-sm uppercase tracking-widest">A new egg is ready.</div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-md p-6 select-none">
      <div className="animate-modal-in w-full max-w-md glass-card-purple p-8 md:p-10 flex flex-col items-center gap-8 glow-purple">
        <div className="text-center space-y-3">
          <div className="flex justify-center"><PetDisplay pet={activePet} size={100} isHappy={true} /></div>
          <div className="font-black text-sm uppercase tracking-widest text-neutral-400">{activePet?.name}</div>
          <div className="gradient-text font-black text-4xl">+{potentialXP.toLocaleString()} XP</div>
          <div className="text-neutral-400 text-xs font-medium">XP pending confirmation</div>
        </div>

        <div className="text-center">
          <h2 className="text-xl md:text-2xl font-black leading-tight">
            Session complete<br />
            <span className="text-neutral-400 text-base font-medium">Were you focused for the whole session?</span>
          </h2>
        </div>

        <div className="w-full flex flex-col gap-4">
          <button
            id="honor-focused-btn"
            onClick={onFocused}
            disabled={resolving}
            className="w-full py-5 rounded-2xl font-black text-xl btn-primary text-white disabled:opacity-50"
          >
            {resolving ? 'Saving...' : 'Yes, I stayed focused'}
          </button>
          <button
            id="honor-broke-btn"
            onClick={onBroke}
            disabled={resolving}
            className="w-full py-5 rounded-2xl font-black text-xl btn-danger disabled:opacity-50"
          >
            {resolving ? '...' : 'No, I got distracted'}
          </button>
        </div>

        <p className="text-xs text-neutral-700 italic text-center">
          Be honest — your companion&apos;s progress depends on it.
        </p>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Main Home Page
// ─────────────────────────────────────────────

export default function Home() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState(true);

  const [tasks, setTasks] = useState<Task[]>([]);
  const [activeSession, setActiveSession] = useState<ActiveSession | null>(null);
  const [inputText, setInputText] = useState('');
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(Date.now());

  const [activePet, setActivePet] = useState<Pet | null>(null);
  const [retiredPets, setRetiredPets] = useState<Pet[]>([]);
  const [modalState, setModalState] = useState<HonorModalState>('hidden');
  const [resolving, setResolving] = useState(false);
  const [shakeKey, setShakeKey] = useState(0);
  const [happyKey, setHappyKey] = useState(0); 
  const [showHallOfFame, setShowHallOfFame] = useState(false);
  const [customPetName, setCustomPetName] = useState('');

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setAuthChecking(false);
    });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
    });
    return () => subscription.unsubscribe();
  }, []);

  const apiFetch = async (url: string, options: RequestInit = {}) => {
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;
    return fetch(url, {
      ...options,
      headers: {
        ...options.headers,
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    });
  };

  const fetchState = useCallback(async () => {
    if (!user) return;
    try {
      const [taskRes, petRes] = await Promise.all([
        apiFetch(`/api/task?userId=${user.id}`),
        apiFetch(`/api/pet?userId=${user.id}`),
      ]);

      if (taskRes.ok) {
        const data = await taskRes.json();
        setActiveSession(normalizeSession(data.activeSession, user.id));
      }

      if (petRes.ok) {
        const data = await petRes.json();
        setActivePet(data.activePet);
        setRetiredPets(data.retiredPets ?? []);
      }

      const { data: latestTasks, error } = await supabase
        .from('tasks')
        .select('*')
        .eq('user_id', user.id)
        .order('position', { ascending: true });

      if (!error && latestTasks) setTasks(latestTasks);
    } catch (e) {
      console.error('Fetch State Error:', e);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      fetchState();
      const tick = () => { if (!document.hidden) fetchState(); };
      const interval = setInterval(tick, 4000);
      document.addEventListener('visibilitychange', tick);
      return () => { clearInterval(interval); document.removeEventListener('visibilitychange', tick); };
    }
  }, [user, fetchState]);

  const stateRef = useRef({ tasks, activeSession });
  useEffect(() => { stateRef.current = { tasks, activeSession }; }, [tasks, activeSession]);

  const transitioningRef = useRef(false);

  // Also chime when a running phase ends for any reason (e.g. another device's transition picked up by polling)
  const prevRunningRef = useRef(false);
  useEffect(() => {
    const running = !!activeSession?.endTime;
    const waiting = !!activeSession && isTimedMode(activeSession.mode) && !activeSession.endTime;
    if (prevRunningRef.current && waiting) playChime();
    prevRunningRef.current = running;
  }, [activeSession]);

  // Browsers block audio until a user gesture; unlock on first interaction.
  useEffect(() => {
    const unlock = () => { const c = getAudioCtx(); if (c?.state === 'suspended') void c.resume(); };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    return () => { window.removeEventListener('pointerdown', unlock); window.removeEventListener('keydown', unlock); };
  }, []);

  // Server says there's no session: drop any stale local fallback start time
  useEffect(() => {
    if (user && activeSession === null && !loading) writeSessionStart(user.id, null);
  }, [activeSession, user, loading]);

  useEffect(() => {
    const timerInterval = setInterval(() => {
      const currentNow = Date.now();
      setNow(currentNow);

      const session = stateRef.current?.activeSession;
      if (session?.endTime && !session.pausedAt && currentNow >= session.endTime && !transitioningRef.current && user) {
        transitioningRef.current = true;
        playChime();
        apiFetch('/api/task', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'transition_timer', userId: user.id }),
        }).then(res => res.json()).then(data => {
          setActiveSession(normalizeSession(data.activeSession, user.id));
        }).finally(() => { transitioningRef.current = false; });
      }
    }, 1000);
    return () => clearInterval(timerInterval);
  }, [user]);

  const isTamaSession = activeSession?.mode === 'tamagotchi' || activeSession?.mode === 'tamagotchi_pomodoro';
  const focusMs = activeSession ? focusMsAt(activeSession, now) : 0;
  const potentialXP = isTamaSession ? xpForElapsed(focusMs) : 0;

  // Bounce the pet whenever XP ticks up
  const prevXpRef = useRef(0);
  useEffect(() => {
    if (potentialXP > prevXpRef.current && prevXpRef.current > 0) setHappyKey(k => k + 1);
    prevXpRef.current = potentialXP;
  }, [potentialXP]);

  // Another device ended the session while the honor modal was open here
  useEffect(() => {
    if (!activeSession && modalState === 'asking') setModalState('hidden');
  }, [activeSession, modalState]);

  useEffect(() => {
    if (!activeSession) { document.title = 'Ya Machur'; return; }
    const waiting = isTimedMode(activeSession.mode) && !activeSession.endTime;
    let label: string;
    if (waiting) label = activeSession.phase === 'break' ? 'Break ready' : 'Focus ready';
    else if (activeSession.pausedAt) label = 'Paused';
    else {
      const s = activeSession.endTime ? Math.max(0, Math.floor((activeSession.endTime - now) / 1000)) : Math.floor(focusMs / 1000);
      label = `${Math.floor(s / 60).toString().padStart(2, '0')}:${(s % 60).toString().padStart(2, '0')}`;
    }
    document.title = `${label}${isTamaSession ? ` · +${potentialXP} XP` : ''} · Ya Machur`;
  }, [activeSession, now, focusMs, potentialXP, isTamaSession]);

  useEffect(() => {
    if (!isTamaSession) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [isTamaSession]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const handleDragEnd = async (event: DragEndEvent) => {
    if (!user) return;
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = tasks.findIndex(t => t.id === active.id);
      const newIndex = tasks.findIndex(t => t.id === over.id);
      const newTasks = arrayMove(tasks, oldIndex, newIndex);
      setTasks(newTasks);
      const payload = newTasks.map((t, i) => ({ id: t.id, user_id: user.id, position: i, name: t.name, completed: t.completed }));
      await supabase.from('tasks').upsert(payload, { onConflict: 'id' });
    }
  };

  const action = async (payload: { action: string; taskId?: string; mode?: string }) => {
    if (!user) return;
    setLoading(true);
    try {
      if (['start_session', 'stop_session', 'transition_timer', 'start_phase', 'skip_break', 'pause_session', 'resume_session'].includes(payload.action)) {
        await apiFetch('/api/task', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, userId: user.id }),
        });
      }
      if (payload.action === 'toggle_task' && payload.taskId) {
        const target = tasks.find(t => t.id === payload.taskId);
        if (target) {
          setTasks(prev => prev.map(t => t.id === payload.taskId ? { ...t, completed: !t.completed } : t));
          await supabase.from('tasks').update({ completed: !target.completed }).eq('id', payload.taskId).eq('user_id', user.id);
        }
      } else if (payload.action === 'delete_task' && payload.taskId) {
        setTasks(prev => prev.filter(t => t.id !== payload.taskId));
        await supabase.from('tasks').delete().eq('id', payload.taskId).eq('user_id', user.id);
      }
      await fetchState();
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const handleStartTamagotchi = async (mode: 'infinite' | 'pomodoro' = 'infinite') => {
    if (!user || activeSession) return;
    setLoading(true);
    try {
      const nameToSave = customPetName.trim();
      const res = await apiFetch('/api/pet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'start_tamagotchi', userId: user.id, name: nameToSave, mode }),
      });
      const data = await res.json();
      if (data.activePet) setActivePet(data.activePet);
      setCustomPetName('');
      const startTime = Date.now();
      writeSessionStart(user.id, startTime);
      setActiveSession({
        taskId: null,
        taskName: mode === 'pomodoro' ? 'Pomodoro 50/10' : 'Tamagotchi Session',
        mode: mode === 'pomodoro' ? 'tamagotchi_pomodoro' : 'tamagotchi',
        phase: 'work',
        endTime: mode === 'pomodoro' ? startTime + phaseDuration('tamagotchi_pomodoro', 'work') : null,
        focusMs: 0,
        startedAt: startTime,
      });
      await fetchState(); // pick up the server's exact times
    } catch (e) {
      console.error(e);
    } finally {
      setLoading(false);
    }
  };

  const handleRenamePet = async () => {
    const name = customPetName.trim();
    if (!user || !activePet || !name) { setCustomPetName(''); return; }
    setActivePet({ ...activePet, name });
    setCustomPetName('');
    await supabase.from('pets').update({ name }).eq('id', activePet.id).eq('user_id', user.id);
  };

  const handleRequestStop = () => { if (isTamaSession) setModalState('asking'); };

  const handleVerdict = async (verdict: 'focused' | 'broke') => {
    if (!user || !isTamaSession || resolving) return;
    setResolving(true);
    const potentialXp = potentialXP;
    try {
      const res = await apiFetch('/api/pet', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'resolve_session', userId: user.id, verdict, potentialXp }),
      });
      const data = await res.json();
      writeSessionStart(user.id, null);
      setActiveSession(null);
      if (verdict === 'broke') {
        setModalState('broke_death');
        if (data.newPet) setActivePet(data.newPet);
        setTimeout(() => { setModalState('hidden'); setShakeKey(k => k + 1); }, 3000);
      } else {
        if (data.event === 'retired' || data.event === 'evolved') {
          if (data.newPet || data.updatedPet) setActivePet(data.newPet || data.updatedPet);
          setModalState(data.event as HonorModalState);
          setTimeout(() => setModalState('hidden'), 3500);
        } else {
          if (data.updatedPet) setActivePet(data.updatedPet);
          setModalState('hidden');
        }
        fetchState();
      }
    } catch (e) {
      console.error(e);
      setModalState('hidden');
    } finally {
      setResolving(false);
    }
  };

  const handleAddTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inputText.trim() || !user) return;
    const newTaskName = inputText.trim();
    setInputText('');
    setLoading(true);
    const nextPos = tasks.length;
    const { data: newTasks } = await supabase.from('tasks').insert([{ name: newTaskName, position: nextPos, user_id: user.id }]).select();
    if (newTasks) setTasks(prev => [...prev, newTasks[0]]);
    setLoading(false);
  };

  const calculateTimeLeft = (endTime: number | null) => {
    if (!endTime) return '';
    const diff = endTime - (activeSession ? effectiveNow(activeSession, now) : now);
    if (diff <= 0) return '00:00';
    const totalSeconds = Math.floor(diff / 1000);
    const m = Math.floor(totalSeconds / 60).toString().padStart(2, '0');
    const s = (totalSeconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const handleLogout = async () => { await supabase.auth.signOut(); };

  if (authChecking) return <main className="flex min-h-screen items-center justify-center bg-bg-deep text-white"><div className="animate-pulse opacity-50 uppercase tracking-widest">Loading…</div></main>;
  if (!user) return <AuthPage />;

  const isPomodoro = activeSession?.mode === 'pomodoro';
  const isBreak = activeSession?.phase === 'break';
  const isTamagotchi = isTamaSession;
  const isWaiting = !!activeSession && isTimedMode(activeSession.mode) && !activeSession.endTime;
  const elapsedSeconds = Math.floor(focusMs / 1000);
  const breakMinutes = activeSession ? Math.round(phaseDuration(activeSession.mode, 'break') / 60000) : 0;
  const workMinutes = activeSession ? Math.round(phaseDuration(activeSession.mode, 'work') / 60000) : 0;
  const isPaused = !!activeSession?.pausedAt;
  const pauseButton = activeSession && !isWaiting ? (
    <button
      onClick={() => action({ action: isPaused ? 'resume_session' : 'pause_session' })}
      disabled={loading}
      className="btn-secondary font-bold text-lg px-12 py-4 rounded-2xl disabled:opacity-50"
    >
      {isPaused ? 'Resume' : 'Pause'}
    </button>
  ) : null;
  const pausedBadge = isPaused ? (
    <div className="inline-block glass-card px-4 py-1 rounded-full text-xs uppercase tracking-widest font-bold text-glass-cyan">Paused</div>
  ) : null;
  const endSession = isTamagotchi ? handleRequestStop : () => action({ action: 'stop_session' });

  return (
    <>
      <HonorModal modalState={modalState} potentialXP={potentialXP} activePet={activePet} onFocused={() => handleVerdict('focused')} onBroke={() => handleVerdict('broke')} resolving={resolving} />

      <main className={`flex min-h-screen items-center justify-center px-6 py-12 transition-all duration-1000 overflow-y-auto ${
        'bg-glass-scene text-white'
      }`}>

        {!activeSession && (
          <div className="w-full max-w-3xl transform scale-100 opacity-100 transition-all">
            <div className="mb-10 text-center flex flex-col items-center">
              <div className="flex items-center gap-4 mb-3">
                <Image src="/logo.png" priority alt="Logo" width={64} height={64} className="rounded-2xl glow-purple-sm" />
                <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-white">Ya Machur</h1>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                <p className="text-neutral-400 font-medium text-sm">Focus dashboard</p>
                <Link href="/setup" className="btn-secondary px-3 py-1 rounded-md text-xs font-medium transition-colors">Setup</Link>
                <button onClick={handleLogout} className="btn-secondary px-3 py-1 rounded-md text-xs font-medium transition-colors">Sign out</button>
              </div>
            </div>

            {activePet && (
              <div key={shakeKey} className={`mb-8 glass-card-purple p-6 flex flex-col items-center gap-4 glow-purple-sm ${shakeKey > 0 ? 'animate-shake' : ''}`}>
                <div className="flex flex-col sm:flex-row items-center gap-4 w-full text-center sm:text-left">
                  <div className="shrink-0 mx-auto sm:mx-0">
                    <PetDisplay pet={activePet} size={72} />
                  </div>
                  <div className="flex-1">
                    <div className="flex items-center justify-center sm:justify-start gap-2 mb-1">
                      <span className="font-black text-lg">{activePet.name}</span>
                      <button onClick={() => setCustomPetName(activePet.name)} className="text-neutral-500 hover:text-glass-cyan transition-colors">
                         <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                      </button>
                      <span className="text-xs glass-card px-2 py-0.5 rounded-full uppercase tracking-widest font-bold text-neutral-300">Lv {getStage(activePet.current_xp).level} · {getStage(activePet.current_xp).name}</span>
                    </div>
                    <div className="text-sm text-neutral-400">{activePet.sessions_survived} survived · {activePet.current_xp.toLocaleString()} XP</div>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2 shrink-0">
                    <button onClick={() => handleStartTamagotchi('infinite')} disabled={loading} className="shrink-0 btn-primary px-5 py-3 rounded-xl text-sm uppercase tracking-widest font-bold text-white">Start focus session</button>
                    <button onClick={() => handleStartTamagotchi('pomodoro')} disabled={loading} className="shrink-0 btn-secondary px-5 py-3 rounded-xl text-sm uppercase tracking-widest font-bold">Pomodoro 50/10</button>
                  </div>
                </div>
                {customPetName && (
                   <div className="w-full flex gap-2 mt-4 glass-card p-2 rounded-xl">
                     <input value={customPetName} onChange={(e) => setCustomPetName(e.target.value)} placeholder="Enter name..." className="flex-1 bg-transparent border-b-2 border-white/10 px-2 py-1 text-sm outline-none focus:border-glass-purple font-bold text-white shadow-none" />
                     <button onClick={handleRenamePet} className="text-xs font-black text-glass-cyan uppercase tracking-widest px-2 hover:opacity-70">Save</button>
                     <button onClick={() => setCustomPetName('')} className="text-xs font-bold text-neutral-400 uppercase tracking-widest px-2 hover:opacity-70">Cancel</button>
                   </div>
                )}
                <XPBar pet={activePet} />
              </div>
            )}

            {!activePet && !loading && (
              <div className="mb-8 glass-card border-dashed border-white/20 p-8 flex flex-col items-center gap-6 text-center glow-purple-sm">
                <div className="flex justify-center">
                  <PetDisplay pet={null} size={96} />
                </div>
                <div className="font-black text-xl mb-1 text-white">Meet your focus companion.<br/><span className="text-neutral-400 text-sm font-normal">Give it a name to get started.</span></div>
                <input type="text" maxLength={15} placeholder="Enter Name..." value={customPetName} onChange={(e) => setCustomPetName(e.target.value)} className="w-full max-w-[200px] glass-input text-center font-bold text-lg px-2 py-2" />
                <div className="flex flex-col sm:flex-row gap-4">
                  <button onClick={() => handleStartTamagotchi('infinite')} disabled={loading} className="btn-primary text-white font-black px-8 py-4 rounded-xl uppercase tracking-widest text-sm">Start with {customPetName.trim() || 'a new companion'}</button>
                  <button onClick={() => handleStartTamagotchi('pomodoro')} disabled={loading} className="btn-secondary font-black px-8 py-4 rounded-xl uppercase tracking-widest text-sm">Pomodoro 50/10</button>
                </div>
              </div>
            )}

            <TaktilCard userId={user.id} />

            <form onSubmit={handleAddTask} className="flex gap-4 mb-10 w-full">
              <input type="text" required value={inputText} onChange={(e) => setInputText(e.target.value)} placeholder="Add a task…" className="flex-1 glass-input px-4 py-3 text-base" autoComplete="off" />
              <button type="submit" disabled={!inputText.trim() || loading} className="btn-primary text-white font-bold px-8 rounded-lg text-sm">Add task</button>
            </form>

            <div className="space-y-8">
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <div className="space-y-4">
                  <SortableContext items={tasks.filter(t => !t.completed).map(t => t.id)} strategy={verticalListSortingStrategy}>
                    {tasks.filter(t => !t.completed).map(task => <SortableTaskItem key={task.id} task={task} action={action} />)}
                  </SortableContext>
                  {tasks.filter(t => !t.completed).length === 0 && <div className="text-center text-neutral-400 py-10 italic glass-card border-dashed">No open tasks. Add one above.</div>}
                </div>
              </DndContext>
              {tasks.filter(t => t.completed).length > 0 && (
                <div className="pt-6 border-t border-white/10">
                  <h3 className="text-neutral-400 font-semibold text-sm mb-4">Completed</h3>
                  <div className="space-y-3">
                    {tasks.filter(t => t.completed).map(task => (
                      <div key={task.id} className="group glass-card p-4 flex items-center justify-between opacity-60 hover:opacity-100 transition-opacity">
                        <span className="text-lg font-medium line-through text-neutral-400 truncate">{task.name}</span>
                        <div className="flex gap-3"><button onClick={() => action({ action: 'toggle_task', taskId: task.id })} className="text-glass-cyan hover:text-white transition-colors text-xs font-bold uppercase">Undo</button><button onClick={() => action({ action: 'delete_task', taskId: task.id })} className="text-neutral-500 hover:text-red-400 text-xl leading-none">&times;</button></div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {retiredPets.length > 0 && (
              <div className="mt-12 pt-8 border-t border-white/10">
                <button onClick={() => setShowHallOfFame(h => !h)} className="flex items-center gap-3 mb-6 text-neutral-400 hover:text-yellow-400 transition-colors group"><h3 className="font-semibold text-sm">Retired companions ({retiredPets.length})</h3></button>
                {showHallOfFame && <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">{retiredPets.map(pet => <PetHallCard key={pet.id} pet={pet} />)}</div>}
              </div>
            )}
          </div>
        )}

        {activeSession && isTamagotchi && !isBreak && !isWaiting && (
          <div className="w-full max-w-lg text-center space-y-10">
            <div className="relative flex items-center justify-center py-6">
              <div className="absolute inset-0 flex items-center justify-center">
                <div className="w-48 h-48 rounded-full border-4 border-glass-purple/30 animate-focus-aura opacity-0" />
                <div className="absolute w-64 h-64 rounded-full border-2 border-glass-cyan/20 animate-focus-aura delay-1000 opacity-0" />
              </div>
              <div className="absolute inset-0 pointer-events-none">
                {[...Array(6)].map((_, i) => (
                  <div key={i} className="absolute animate-sparkle opacity-0 text-glass-cyan/60 text-xl" style={{ left: `${20 + spread(i, 97) * 60}%`, top: `${40 + spread(i + 5, 89) * 40}%`, animationDelay: `${i * 0.7}s` }}>✨</div>
                ))}
              </div>
              <div key={happyKey} className="relative z-10 transition-all duration-300">
                <PetDisplay pet={activePet} size={200} isHappy={happyKey > 0} className="md:w-[250px] md:h-[250px]" />
              </div>
            </div>
            <div className={`font-black text-lg uppercase tracking-widest transition-all duration-300 ${happyKey > 0 ? 'gradient-text scale-110' : 'text-neutral-300'}`}>
              {activePet?.name ?? 'Unnamed'}
            </div>
            <div className="space-y-2">
              <div className="font-black tabular-nums text-5xl md:text-7xl tracking-tighter text-white drop-shadow-lg">
                {activeSession?.mode === 'tamagotchi_pomodoro' && activeSession.phase === 'work'
                  ? calculateTimeLeft(activeSession.endTime)
                  : formatElapsed(elapsedSeconds)}
              </div>
              <div className="gradient-text font-black text-2xl md:text-3xl">+{potentialXP.toLocaleString()} XP</div>
              <div className="text-xs text-neutral-400 font-medium">XP earned this session</div>
            </div>
            <div className="px-4 w-full max-w-xs mx-auto"><XPBar pet={activePet} potentialXp={potentialXP} /></div>
            {pausedBadge}
            <div className="flex flex-col items-center gap-4">{pauseButton}</div>
            <button onClick={handleRequestStop} disabled={resolving} className="w-full btn-primary font-semibold text-lg px-12 py-4 rounded-xl text-white"><span className="relative z-10">End session</span></button>
          </div>
        )}

        {activeSession && isWaiting && (
          <div className="w-full max-w-lg text-center space-y-10">
            {isTamagotchi && <div className="flex justify-center"><PetDisplay pet={activePet} size={140} isHappy={isBreak} /></div>}
            <div className="space-y-4">
              <h2 className="font-black text-4xl md:text-6xl text-white">{isBreak ? 'Time for a break' : 'Back to learning'}</h2>
              <p className="text-neutral-400 text-base md:text-lg">
                {isBreak
                  ? `Focus block done. Start your ${breakMinutes}-minute break when you're ready.`
                  : `Break's over. Start the next ${workMinutes}-minute focus block when you're ready.`}
              </p>
              {isTamagotchi && <div className="gradient-text font-black text-2xl">+{potentialXP.toLocaleString()} XP so far</div>}
            </div>
            <div className="flex flex-col items-center gap-4">
              <button onClick={() => action({ action: 'start_phase' })} disabled={loading} className="w-full btn-primary font-black text-xl px-12 py-5 rounded-2xl text-white disabled:opacity-50">
                {isBreak ? 'Start break' : 'Start focus'}
              </button>
              {isBreak && <button onClick={() => action({ action: 'skip_break' })} disabled={loading} className="w-full btn-secondary font-bold text-lg px-12 py-4 rounded-2xl">Skip break, keep focusing</button>}
              <button onClick={endSession} disabled={resolving} className="text-neutral-500 hover:text-white transition-colors text-sm font-medium uppercase tracking-widest pt-2">End session</button>
            </div>
          </div>
        )}

        {activeSession && !isWaiting && (isBreak || !isTamagotchi) && (
          <div className="w-full max-w-5xl text-center space-y-12">
            {isBreak ? (
              <div className="space-y-8"><h2 className="font-bold text-5xl md:text-7xl text-neutral-400">Break time</h2><div className="tabular-nums font-black text-6xl md:text-8xl text-white/90">{calculateTimeLeft(activeSession.endTime)}</div></div>
            ) : (
              <><div><div className="font-medium text-sm mb-6 text-neutral-400">{isPomodoro ? 'Pomodoro · focus' : 'Open-ended focus'}</div><h2 className="font-black text-4xl md:text-6xl text-white">{activeSession.taskName}</h2></div>
                {isPomodoro && <div className="tabular-nums font-black py-8 text-[6rem] md:text-[12rem] text-white drop-shadow-lg">{calculateTimeLeft(activeSession.endTime)}</div>}
              </>
            )}
            <div className="flex flex-col items-center gap-6 pt-8">
              {isBreak ? (
                <>
                  {pausedBadge}
                  {pauseButton}
                  <button onClick={() => action({ action: 'skip_break' })} disabled={loading} className="font-black text-xl md:text-3xl px-12 py-6 rounded-2xl transition-all btn-secondary">Skip break</button>
                  <button onClick={endSession} disabled={resolving} className="text-neutral-500 hover:text-white transition-colors text-sm font-medium uppercase tracking-widest">End session</button>
                </>
              ) : (
                <>
                  {pausedBadge}
                  {pauseButton}
                  <button onClick={() => action({ action: 'stop_session' })} className="font-black text-xl md:text-3xl px-12 py-6 rounded-2xl transition-all btn-danger"><span className="relative z-10">Finish</span></button>
                  <button onClick={() => action({ action: 'stop_session' })} className="text-neutral-500 hover:text-white transition-colors text-sm font-medium uppercase tracking-widest">Cancel</button>
                </>
              )}
            </div>
          </div>
        )}
      </main>
    </>
  );
}
