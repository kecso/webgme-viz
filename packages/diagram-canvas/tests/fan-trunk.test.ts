import { describe, expect, it } from 'vitest';
import { fanTrunk } from '../src/fan-trunk.js';

describe('fanTrunk', () => {
  const red = { id: 'a', points: [{ x: 826, y: 332 }, { x: 947, y: 332 }, { x: 947, y: 465 }, { x: 1015, y: 465 }] };
  const blue = { id: 'b', points: [{ x: 826, y: 371 }, { x: 889, y: 371 }, { x: 889, y: 648 }, { x: 1015, y: 648 }] };

  it('lets two edges out of one side share the run to the nearer bend', () => {
    const fan = fanTrunk([red, blue])!;
    expect(fan.trunk).toEqual([{ x: 826, y: 351.5 }, { x: 889, y: 351.5 }]);
    expect(fan.fork).toEqual({ x: 889, y: 351.5 });
    expect(fan.routes.get('a')!.branch).toEqual([
      { x: 889, y: 351.5 },
      { x: 947, y: 351.5 },
      { x: 947, y: 465 },
      { x: 1015, y: 465 },
    ]);
    // the nearer edge leaves the fork straight down
    expect(fan.routes.get('b')!.branch[0]).toEqual({ x: 889, y: 351.5 });
    expect(fan.routes.get('b')!.branch[1]).toEqual({ x: 889, y: 648 });
    // every route stays orthogonal
    for (const r of fan.routes.values()) {
      for (let i = 1; i < r.full.length; i++) {
        const [p, q] = [r.full[i - 1]!, r.full[i]!];
        expect(p.x === q.x || p.y === q.y).toBe(true);
      }
    }
  });

  it('draws the edges as they are when they do not leave the same way', () => {
    const left = { id: 'c', points: [{ x: 826, y: 380 }, { x: 760, y: 380 }, { x: 760, y: 500 }, { x: 700, y: 500 }] };
    expect(fanTrunk([red, left])).toBeNull();
    expect(fanTrunk([red])).toBeNull();
  });

  it('does not make a run too short to see', () => {
    const near = { id: 'd', points: [{ x: 826, y: 371 }, { x: 830, y: 371 }, { x: 830, y: 648 }, { x: 1015, y: 648 }] };
    expect(fanTrunk([red, near])).toBeNull();
  });
});
