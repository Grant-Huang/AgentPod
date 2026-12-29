export type TokenPolicy = { mode: 'elastic' | 'strict'; target: number; cap: number };
export const defaultTokenPolicy: TokenPolicy = { mode: 'elastic', target: 80000, cap: 240000 };

export function tokenPolicy(raw: unknown): TokenPolicy {
  const p = raw as Partial<TokenPolicy> | null;
  const clamp = (n: unknown, fallback: number) => typeof n === 'number' && Number.isFinite(n)
    ? Math.min(1000000, Math.max(1000, Math.round(n))) : fallback;
  const target = clamp(p?.target, defaultTokenPolicy.target);
  return { mode: p?.mode === 'strict' ? 'strict' : 'elastic', target, cap: Math.max(target, clamp(p?.cap, defaultTokenPolicy.cap)) };
}
