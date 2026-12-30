import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

// Mechanical guards for the module structure described in ARCHITECTURE.md.
const root = path.resolve(import.meta.dir, '..');
const scanRoots = ['src/shared', 'src/i18n', 'src/client', 'src/ui', 'service', 'status', 'background'];

const sourceFiles = (): string[] => {
  const files: string[] = [];
  const walk = (relative: string) => {
    const absolute = path.join(root, relative);
    for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
      const child = `${relative}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(child);
    }
  };
  for (const base of scanRoots) walk(base);
  return files.sort();
};

const importsOf = (file: string): string[] => {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const specs: string[] = [];
  for (const match of text.matchAll(/(?:from\s+|import\(\s*)['"]([^'"]+)['"]/g)) {
    const spec = match[1] ?? '';
    if (!spec.startsWith('.')) continue;
    specs.push(path.posix.normalize(path.posix.join(path.posix.dirname(file), spec)));
  }
  return specs;
};

const externalOf = (file: string): string[] => {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  const specs: string[] = [];
  for (const match of text.matchAll(/(?:from\s+|import\(\s*)['"]([^'"]+)['"]/g)) {
    const spec = match[1] ?? '';
    if (spec.startsWith('.')) continue;
    specs.push(spec);
  }
  return specs;
};

const files = sourceFiles();
const production = files.filter((file) => !file.endsWith('.test.ts') && file !== 'src/ui/test-dom.ts');
const within = (prefix: string) => (file: string) => file.startsWith(prefix);

describe('architecture guards', () => {
  test('shared contracts and translations are leaves', () => {
    for (const file of files.filter(within('src/shared/'))) {
      for (const dependency of importsOf(file)) expect(dependency.startsWith('src/shared/')).toBe(true);
    }
    for (const file of files.filter(within('src/i18n/'))) {
      for (const dependency of importsOf(file)) expect(dependency.startsWith('src/i18n/')).toBe(true);
    }
  });

  test('guest code and the service never cross the seam', () => {
    const guest = production.filter((file) => (
      within('src/client/')(file) || within('src/ui/')(file) || within('status/')(file) || within('background/')(file)
    ));
    for (const file of guest) {
      for (const dependency of importsOf(file)) expect(dependency.startsWith('service/')).toBe(false);
      for (const dependency of externalOf(file)) expect(dependency.startsWith('node:')).toBe(false);
    }
    for (const file of production.filter(within('service/'))) {
      for (const dependency of importsOf(file)) {
        expect(dependency.startsWith('src/client/')).toBe(false);
        expect(dependency.startsWith('src/ui/')).toBe(false);
        expect(dependency.startsWith('status/')).toBe(false);
        expect(dependency.startsWith('background/')).toBe(false);
      }
    }
  });

  test('client and UI layers only point downward', () => {
    for (const file of production.filter(within('src/client/'))) {
      for (const dependency of importsOf(file)) {
        expect(dependency.startsWith('src/ui/')).toBe(false);
        expect(dependency.startsWith('status/')).toBe(false);
        expect(dependency.startsWith('background/')).toBe(false);
        expect(dependency.startsWith('service/')).toBe(false);
      }
    }
    for (const file of production.filter(within('src/ui/primitives/'))) {
      for (const dependency of importsOf(file)) {
        expect(dependency.startsWith('src/ui/work-status/')).toBe(false);
        expect(dependency.startsWith('src/client/')).toBe(false);
        expect(dependency.startsWith('service/')).toBe(false);
      }
    }
  });

  test('service utilities are leaves', () => {
    for (const file of production.filter(within('service/util/'))) {
      for (const dependency of importsOf(file)) expect(dependency.startsWith('service/util/')).toBe(true);
      for (const dependency of externalOf(file)) expect(dependency.startsWith('node:')).toBe(true);
    }
  });

  test('source-control provider stays independent of service features', () => {
    for (const file of production.filter(within('service/source-control/'))) {
      for (const dependency of importsOf(file)) {
        expect(
          dependency.startsWith('service/source-control/') || dependency.startsWith('service/util/') || dependency.startsWith('src/shared/'),
        ).toBe(true);
      }
    }
  });

  test('work-status and agent features depend on connection/provider, not each other or entrypoints', () => {
    for (const file of production.filter((entry) => within('service/work-status/')(entry) || within('service/agent/')(entry))) {
      const own = file.startsWith('service/work-status/') ? 'service/work-status/' : 'service/agent/';
      const sibling = own === 'service/work-status/' ? 'service/agent/' : 'service/work-status/';
      for (const dependency of importsOf(file)) {
        expect(dependency.startsWith(sibling)).toBe(false);
        expect(dependency === 'service/main.ts' || dependency === 'service/server.ts').toBe(false);
        const allowed = dependency.startsWith(own) || dependency.startsWith('service/connection/')
          || dependency.startsWith('service/source-control/') || dependency.startsWith('service/util/')
          || dependency.startsWith('src/shared/');
        expect(allowed).toBe(true);
      }
    }
  });

  test('only the service transport calls serviceRequest and only the proxy talks to Bitbucket HTTP', () => {
    const callers = production
      .filter((file) => fs.readFileSync(path.join(root, file), 'utf8').includes('serviceRequest'))
      .sort();
    expect(callers).toEqual(['src/client/work-status/service-transport.ts']);

    const forwarders = production
      .filter((file) => file.startsWith('service/') && fs.readFileSync(path.join(root, file), 'utf8').includes("from 'node:https'"))
      .sort();
    expect(forwarders).toEqual(['service/connection/images.ts', 'service/connection/proxy.ts']);
  });
});
