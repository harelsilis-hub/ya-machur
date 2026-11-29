// Single source of truth for the pet's evolution line.
// There is one special creature (an ember dragon) with 10 stages.
// The stage is always derived from total XP, so thresholds can be retuned freely.

export interface EvolutionStage {
  level: number;     // 1-based
  key: string;       // stored in pets.evolution_stage
  name: string;
  minXp: number;     // cumulative XP needed to reach this stage
}

export const EVOLUTION_STAGES: EvolutionStage[] = [
  { level: 1,  key: 'egg',       name: 'Ember Egg',  minXp: 0 },
  { level: 2,  key: 'hatchling', name: 'Hatchling',  minXp: 400 },     // ~40 min of focus
  { level: 3,  key: 'whelp',     name: 'Whelp',      minXp: 1000 },
  { level: 4,  key: 'drakeling', name: 'Drakeling',  minXp: 2000 },
  { level: 5,  key: 'juvenile',  name: 'Juvenile',   minXp: 3500 },
  { level: 6,  key: 'wyvern',    name: 'Wyvern',     minXp: 5500 },
  { level: 7,  key: 'drake',     name: 'Drake',      minXp: 8000 },
  { level: 8,  key: 'elder',     name: 'Elder',      minXp: 11500 },
  { level: 9,  key: 'ancient',   name: 'Ancient',    minXp: 16000 },
  { level: 10, key: 'mythic',    name: 'Mythic',     minXp: 22000 },   // ~6 h per level near the top
];

/** Total XP at which the final-stage pet retires into the hall of fame (1 XP = 6 s of focus). */
export const RETIRE_XP = 30000;

export function stageIndexForXp(xp: number): number {
  let idx = 0;
  for (let i = 0; i < EVOLUTION_STAGES.length; i++) {
    if (xp >= EVOLUTION_STAGES[i].minXp) idx = i;
  }
  return idx;
}

export function getStage(xp: number): EvolutionStage {
  return EVOLUTION_STAGES[stageIndexForXp(xp)];
}

/** XP range the progress bar should show for the current stage. */
export function stageProgress(xp: number) {
  const idx = stageIndexForXp(xp);
  const stage = EVOLUTION_STAGES[idx];
  const next = EVOLUTION_STAGES[idx + 1];
  const min = stage.minXp;
  const max = next ? next.minXp : RETIRE_XP;
  const pct = Math.min(100, Math.max(0, ((xp - min) / (max - min)) * 100));
  return { stage, next, min, max, pct, isFinal: !next };
}
