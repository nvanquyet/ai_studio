import { describe, expect, it } from 'vitest';
import { resetFrom } from '../src/agency/engine.js';

describe('resetFrom', () => {
  const base = new Date(2026, 11, 20, 20, 0, 0).getTime();
  it('reads a relative reset from the failed run time', () => {
    expect(resetFrom('Individual quota reached. Resets in 28h54m45s.', base)).toBe(base + (28 * 3600 + 54 * 60 + 45) * 1000);
  });
  it('reads a local clock time and rolls to tomorrow when it has passed', () => {
    expect(resetFrom('try again at 8:17 PM.', base)).toBe(new Date(2026, 11, 20, 20, 17).getTime());
    expect(resetFrom('You hit your limit, resets 12:30pm', base)).toBe(new Date(2026, 11, 21, 12, 30).getTime());
  });
  it('gives nothing when the message has no time', () => {
    expect(resetFrom('rate limit hit', base)).toBeUndefined();
  });
});
