import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import en from '../src/ui/i18n/en.ts';
import { DICTIONARIES } from '../src/ui/i18n/index.ts';

export type TranslationMap = Record<string, string>;

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort().join(',');

export const validateDictionaries = (dictionaries: Record<string, TranslationMap>, base: TranslationMap = en): string[] => {
  const problems: string[] = [];
  const baseKeys = Object.keys(base);
  for (const [tag, messages] of Object.entries(dictionaries)) {
    for (const key of baseKeys) {
      const text = messages[key];
      if (typeof text !== 'string' || !text.trim()) {
        problems.push(`${tag}.${key}: missing`);
      } else if (placeholders(text) !== placeholders(base[key]!)) {
        problems.push(`${tag}.${key}: placeholders {${placeholders(text)}} differ from en {${placeholders(base[key]!)}}`);
      }
    }
    for (const key of Object.keys(messages)) {
      if (!(key in base)) problems.push(`${tag}.${key}: unexpected key`);
    }
  }
  return problems;
};

/** Keys referenced directly, as string constants, or through `t(\`prefix_\${...}\`)`. */
export const usedTranslationKeys = (sources: readonly string[], keys: readonly string[]): Set<string> => {
  const known = new Set(keys);
  const used = new Set<string>();
  const dynamicPrefixes = new Set<string>();
  for (const source of sources) {
    for (const match of source.matchAll(/\bt\(\s*(['"])([A-Za-z0-9_]+)\1/g)) {
      if (known.has(match[2]!)) used.add(match[2]!);
    }
    for (const match of source.matchAll(/\bt\(\s*`([A-Za-z0-9_]+)\$\{/g)) {
      dynamicPrefixes.add(match[1]!);
    }
    for (const match of source.matchAll(/(['"])([A-Za-z0-9_]+)\1/g)) {
      if (known.has(match[2]!)) used.add(match[2]!);
    }
  }
  for (const key of keys) {
    for (const prefix of dynamicPrefixes) {
      if (key.startsWith(prefix)) used.add(key);
    }
  }
  return used;
};

export const unusedTranslationKeys = (sources: readonly string[], keys: readonly string[]): string[] => {
  const used = usedTranslationKeys(sources, keys);
  return keys.filter((key) => !used.has(key));
};

const sourceFiles = (root: string): string[] => {
  const files: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory).sort()) {
      if (entry === 'node_modules' || entry === '.git') continue;
      const path = join(directory, entry);
      const stat = statSync(path);
      if (stat.isDirectory()) {
        if (relative(join(root, 'src'), path) === 'ui/i18n') continue;
        walk(path);
      } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry) && entry !== 'test-dom.ts') {
        files.push(path);
      }
    }
  };
  for (const directory of ['src', 'status', 'background']) walk(join(root, directory));
  return files;
};

export const runI18nCheck = (root = process.cwd()) => {
  const problems = validateDictionaries(DICTIONARIES);
  const sources = sourceFiles(root).map((path) => readFileSync(path, 'utf8'));
  const keys = Object.keys(en);
  for (const key of unusedTranslationKeys(sources, keys)) problems.push(`${key}: unused translation key`);
  return {
    problems,
    locales: Object.keys(DICTIONARIES).length,
    keys: keys.length,
  };
};
