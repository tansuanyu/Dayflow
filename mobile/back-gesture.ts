export function isDoubleBack(previousAt: number, now: number, windowMs = 1800): boolean {
  return previousAt > 0 && now - previousAt <= windowMs;
}
