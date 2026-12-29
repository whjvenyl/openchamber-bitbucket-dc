import { describe, expect, test } from 'bun:test';

import { unusedTranslationKeys, usedTranslationKeys, validateDictionaries } from './i18n-check.ts';

describe('i18n catalog checks', () => {
  test('reports missing, blank, placeholder and unexpected translation keys', () => {
    const base = { hello: 'Hello {name}', bye: 'Bye' };
    expect(validateDictionaries({
      en: base,
      de: { hello: 'Hallo {name}', bye: 'Tschüss' },
    }, base)).toEqual([]);
    expect(validateDictionaries({
      de: { hello: 'Hallo {who}', bye: '  ', extra: 'Mehr' },
    }, base)).toEqual([
      'de.hello: placeholders {who} differ from en {name}',
      'de.bye: missing',
      'de.extra: unexpected key',
    ]);
  });

  test('detects direct calls, constants and dynamic pipeline keys', () => {
    const keys = ['hello', 'pipeline_passed', 'pipeline_failed', 'constantKey', 'stateOpen', 'unused'];
    const sources = [
      "t('hello')",
      't("stateOpen")',
      'const values = { a: "constantKey" };',
      't(`pipeline_${state}`)',
      'const label = "not-a-key";',
    ];
    expect([...usedTranslationKeys(sources, keys)].sort()).toEqual([
      'constantKey',
      'hello',
      'pipeline_failed',
      'pipeline_passed',
      'stateOpen',
    ]);
    expect(unusedTranslationKeys(sources, keys)).toEqual(['unused']);
  });
});
