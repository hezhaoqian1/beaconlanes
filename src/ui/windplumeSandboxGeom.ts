import type { Vec2 } from '../sim/contracts';

export interface ClampedCorridorGeom {
  readonly origin: Vec2;
  readonly length: number;
  readonly angle: number;
}

/**
 * Computes exact rendered capsule origin, clamped length, and deflected angle
 * from a simulation-clamped start -> end corridor segment (e.g. Lanternkeeper E
 * after `clampToMap(..., 16)`), falling back to raw aim direction on zero length.
 */
export function computeClampedCorridorGeom(
  start: Vec2,
  end: Vec2,
  fallbackDir: Vec2,
): ClampedCorridorGeom {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy);
  const angle =
    length > 1e-4 ? Math.atan2(dy, dx) : Math.atan2(fallbackDir.y, fallbackDir.x);
  return {
    origin: { x: start.x, y: start.y },
    length,
    angle,
  };
}
