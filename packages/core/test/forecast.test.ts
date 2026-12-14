import { describe, expect, it } from 'vitest';
import { at, buildVelocity, DEFAULT_HOURS, forecast, median, progressOf, type PlanTask, type VelocityTable } from '../src/index.js';

const vel = (over: Partial<Record<string, Partial<Record<'S' | 'M' | 'L', number>>>> = {}): VelocityTable => {
  const t: VelocityTable = {};
  for (const d of ['eng', 'qa', 'art']) {
    t[d] = {} as VelocityTable[string];
    for (const s of ['S', 'M', 'L'] as const) t[d]![s] = { hours: over[d]?.[s] ?? DEFAULT_HOURS[s], samples: 0, source: 'default' };
  }
  return t;
};
const T = (id: string, department: string, size: 'S' | 'M' | 'L', dependsOn: string[] = [], extra: Partial<PlanTask> = {}): PlanTask => ({ id, department, size, dependsOn, ...extra });

describe('median / velocity', () => {
  it('median of odd and even lists', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(() => median([])).toThrow();
  });
  it('uses the median of history once there are 3 samples, otherwise the default', () => {
    const done = [{ department: 'eng', size: 'M' as const, hours: 2 }, { department: 'eng', size: 'M' as const, hours: 3 }, { department: 'eng', size: 'M' as const, hours: 40 }, { department: 'eng', size: 'S' as const, hours: 9 }];
    const v = buildVelocity(done, ['eng', 'qa']);
    expect(v.eng!.M).toEqual({ hours: 3, samples: 3, source: 'history' }); // the 40h outlier does not move the median
    expect(v.eng!.S).toMatchObject({ hours: DEFAULT_HOURS.S, source: 'default', samples: 1 });
    expect(v.qa!.L.source).toBe('default');
  });
  it('ignores non-positive durations', () => {
    const v = buildVelocity([0, -1, 2, 2, 2].map((hours) => ({ department: 'eng', size: 'S' as const, hours })), ['eng']);
    expect(v.eng!.S).toMatchObject({ hours: 2, samples: 3 });
  });
});

describe('forecast', () => {
  it('a chain runs back to back and is the critical path', () => {
    const f = forecast([T('a', 'eng', 'M'), T('b', 'qa', 'S', ['a']), T('c', 'eng', 'S', ['b'])], vel(), { eng: 1, qa: 1 });
    expect(f.totalHours).toBe(4 + 1 + 1);
    expect(f.criticalPath).toEqual(['a', 'b', 'c']);
    expect(f.tasks.map((t) => [t.id, t.startHour, t.endHour])).toEqual([['a', 0, 4], ['b', 4, 5], ['c', 5, 6]]);
  });

  it('independent tasks in different departments run in parallel', () => {
    const f = forecast([T('code', 'eng', 'L'), T('art', 'art', 'M')], vel(), { eng: 1, art: 1 });
    expect(f.totalHours).toBe(12);
    expect(f.tasks.find((t) => t.id === 'art')!.startHour).toBe(0);
    expect(f.criticalPath).toEqual(['code']);
  });

  it('department capacity serialises work: 3 M tasks, 2 slots', () => {
    const f = forecast([T('a', 'eng', 'M'), T('b', 'eng', 'M'), T('c', 'eng', 'M')], vel(), { eng: 2 });
    expect(f.totalHours).toBe(8);
    expect(f.tasks.filter((t) => t.startHour === 0)).toHaveLength(2);
  });

  it('puts the task with the longest chain behind it first (critical path first)', () => {
    // one slot: "long" feeds a 12h task, "short" feeds nothing. long must start first.
    const f = forecast([T('short', 'eng', 'S'), T('long', 'eng', 'S'), T('tail', 'qa', 'L', ['long'])], vel(), { eng: 1, qa: 1 });
    expect(f.tasks.find((t) => t.id === 'long')!.startHour).toBe(0);
    expect(f.tasks.find((t) => t.id === 'short')!.startHour).toBe(1);
    expect(f.totalHours).toBe(13); // long 1 + tail 12; short hides in parallel
    expect(f.criticalPath).toEqual(['long', 'tail']);
  });

  it('a join waits for its slowest dependency', () => {
    const f = forecast([T('a', 'eng', 'S'), T('b', 'art', 'L'), T('j', 'qa', 'S', ['a', 'b'])], vel(), { eng: 1, art: 1, qa: 1 });
    expect(f.tasks.find((t) => t.id === 'j')!.startHour).toBe(12);
    expect(f.criticalPath).toEqual(['b', 'j']);
  });

  it('progress shortens the remaining time', () => {
    const f = forecast([T('a', 'eng', 'L', [], { progress: 0.5 })], vel(), { eng: 1 });
    expect(f.totalHours).toBe(6);
  });

  it('breaks ties deterministically by priority then id', () => {
    const f = forecast([T('b', 'eng', 'S', [], { priority: 1 }), T('a', 'eng', 'S'), T('c', 'eng', 'S', [], { priority: 5 })], vel(), { eng: 1 });
    expect(f.tasks.map((t) => t.id)).toEqual(['c', 'b', 'a']);
  });

  it('warns and assumes 1 slot when a department has no capacity', () => {
    const f = forecast([T('a', 'eng', 'S'), T('b', 'eng', 'S')], vel(), {});
    expect(f.warnings[0]).toMatch(/no capacity/);
    expect(f.totalHours).toBe(2);
  });

  it('rejects cycles, unknown dependencies, duplicates and unknown departments', () => {
    expect(() => forecast([T('a', 'eng', 'S', ['b']), T('b', 'eng', 'S', ['a'])], vel(), { eng: 1 })).toThrow(/cycle/);
    expect(() => forecast([T('a', 'eng', 'S', ['zzz'])], vel(), { eng: 1 })).toThrow(/unknown task/);
    expect(() => forecast([T('a', 'eng', 'S'), T('a', 'eng', 'S')], vel(), { eng: 1 })).toThrow(/duplicate/);
    expect(() => forecast([T('a', 'nope', 'S')], vel(), { nope: 1 })).toThrow(/no velocity/);
  });

  it('an empty plan finishes immediately', () => {
    expect(forecast([], vel(), {})).toMatchObject({ totalHours: 0, criticalPath: [], tasks: [] });
  });

  it('is deterministic: same input, same output', () => {
    const ts = [T('a', 'eng', 'M'), T('b', 'eng', 'M'), T('c', 'qa', 'S', ['a']), T('d', 'qa', 'S', ['b'])];
    expect(forecast(ts, vel(), { eng: 1, qa: 1 })).toEqual(forecast([...ts].reverse(), vel(), { eng: 1, qa: 1 }));
  });
});

describe('at / progressOf', () => {
  it('adds hours to a date without touching the original', () => {
    const now = new Date('2026-12-14T00:00:00Z');
    expect(at(now, 6.5).toISOString()).toBe('2026-12-14T06:30:00.000Z');
    expect(now.toISOString()).toBe('2026-12-14T00:00:00.000Z');
  });
  it('weights progress by typical hours', () => {
    const tasks = [{ ...T('a', 'eng', 'L'), done: true }, { ...T('b', 'eng', 'S'), done: false }, { ...T('c', 'eng', 'M', [], { progress: 0.5 }), done: false }];
    expect(progressOf(tasks, vel())).toEqual({ done: 12 + 0 + 2, total: 17, percent: 82.4 });
    expect(progressOf([], vel()).percent).toBe(0);
  });
});

import { renderGanttHtml } from '../src/index.js';
describe('renderGanttHtml', () => {
  const f = forecast([T('a', 'eng', 'M')], vel(), { eng: 1 });
  const now = new Date('2026-12-14T00:00:00Z');
  it('escapes titles and statuses from outside', () => {
    const html = renderGanttHtml(f, [{ id: 'a', title: '<script>alert(1)</script> & "q"', department: 'eng', status: '<b>x' }], now);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;q&quot;');
    expect(html).not.toMatch(/<b>x/);
  });
  it('contains no scripts or external requests and shows the finish time', () => {
    const html = renderGanttHtml(f, [{ id: 'a', title: 't', department: 'eng', status: 'todo' }], now);
    expect(html).not.toMatch(/<script|src=|href=|http:|https:/);
    expect(html).toContain('2026-12-14 04:00');
  });
  it('marks critical-path bars', () => {
    expect(renderGanttHtml(f, [], now)).toContain('class="b crit"');
  });
});
