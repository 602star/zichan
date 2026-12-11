import { describe, expect, it } from 'vitest';
import { parseCgroupWorkingSet } from '../src/system-monitor.js';

describe('parseCgroupWorkingSet', () => {
  it('subtracts cgroup v2 inactive_file from memory.current to match docker stats', () => {
    const stat = [
      'anon 125829120',
      'file 94371840',
      'inactive_file 73400320',
      'active_file 20971520',
    ].join('\n');
    expect(parseCgroupWorkingSet(220_200_960, stat)).toBe(146_800_640);
  });

  it('subtracts cgroup v1 total_inactive_file when present', () => {
    const stat = 'cache 60000000\ntotal_inactive_file 40000000\n';
    expect(parseCgroupWorkingSet(150_000_000, stat)).toBe(110_000_000);
  });

  it('falls back to raw current when stat is unavailable and clamps negative values to zero', () => {
    expect(parseCgroupWorkingSet(100_000, null)).toBe(100_000);
    expect(parseCgroupWorkingSet(null, 'inactive_file 5000')).toBeNull();
    expect(parseCgroupWorkingSet(10_000, 'inactive_file 50000')).toBe(0);
  });
});
