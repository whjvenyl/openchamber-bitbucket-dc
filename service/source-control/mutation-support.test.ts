import { describe, expect, test } from 'bun:test';

import { mergeStrategyId } from './mutation-support.ts';

describe('merge strategy selection', () => {
  const settings = {
    mergeConfig: {
      defaultStrategy: { id: 'squash', enabled: true },
      strategies: [
        { id: 'no-ff', enabled: true },
        { id: 'squash', enabled: true },
        { id: 'rebase-no-ff', enabled: false },
      ],
    },
  };

  test('maps methods to enabled Bitbucket strategies', () => {
    expect(mergeStrategyId(settings, 'merge')).toBe('no-ff');
    expect(mergeStrategyId(settings, 'squash')).toBe('squash');
  });

  test('uses a conventional strategy when settings carry no strategies', () => {
    expect(mergeStrategyId({}, 'merge')).toBe('no-ff');
    expect(mergeStrategyId({}, 'rebase')).toBe('rebase-no-ff');
  });

  test('refuses disabled methods and unknown method names', () => {
    expect(() => mergeStrategyId(settings, 'rebase')).toThrow('The repository does not enable the "rebase" merge method');
    expect(() => mergeStrategyId(settings, 'fast-forward')).toThrow('merge method must be merge, squash or rebase');
  });
});
