import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const PACKAGES_DIR = join(REPO_ROOT, 'packages');

/**
 * The dependency layering of the monorepo, as an executable rule.
 * A package may depend on the listed workspace packages and nothing else.
 */
const ALLOWED_WORKSPACE_DEPS: Record<string, readonly string[]> = {
  '@slotforge/spec': [],
  '@slotforge/engine-core': ['@slotforge/spec'],
  '@slotforge/math': ['@slotforge/spec', '@slotforge/engine-core'],
  '@slotforge/presentation': ['@slotforge/spec', '@slotforge/engine-core'],
  '@slotforge/asset-pipeline': ['@slotforge/spec'],
  '@slotforge/orchestrator': [
    '@slotforge/spec',
    '@slotforge/engine-core',
    '@slotforge/math',
    '@slotforge/presentation',
    '@slotforge/asset-pipeline',
  ],
};

interface PackageManifest {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function readManifest(dir: string): PackageManifest {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as PackageManifest;
}

function walkTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkTsFiles(full));
    } else if (entry.endsWith('.ts')) {
      out.push(full);
    }
  }
  return out;
}

describe('monorepo layering', () => {
  const packageDirs = readdirSync(PACKAGES_DIR).map((name) => join(PACKAGES_DIR, name));

  it('has exactly the six declared packages', () => {
    const names = packageDirs.map((dir) => readManifest(dir).name).sort();
    expect(names).toEqual(Object.keys(ALLOWED_WORKSPACE_DEPS).sort());
  });

  it.each(packageDirs)('%s only depends on packages below it', (dir) => {
    const manifest = readManifest(dir);
    const allowed = ALLOWED_WORKSPACE_DEPS[manifest.name];
    expect(allowed, `unknown package ${manifest.name}`).toBeDefined();

    const workspaceDeps = Object.keys({
      ...manifest.dependencies,
      ...manifest.devDependencies,
    }).filter((d) => d.startsWith('@slotforge/'));

    for (const dep of workspaceDeps) {
      expect(allowed, `${manifest.name} must not depend on ${dep}`).toContain(dep);
    }
  });
});

/**
 * Removes comments while preserving string literals, so the headless scan below
 * reads code rather than prose. (A comment that merely says "window" is not a
 * DOM dependency; an import string that says "pixi.js" is.)
 *
 * ESLint's `no-restricted-globals` / `no-restricted-imports` blocks scoped to
 * `packages/engine-core/src/**` are the authoritative, AST-based enforcement —
 * this scan is a second, independent net that survives an eslint config edit.
 */
function stripComments(source: string): string {
  return source.replace(/(['"`])(?:\\.|(?!\1)[^\\])*\1|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    /^['"`]/.test(match) ? match : '',
  );
}

describe('engine-core stays headless (constitution #2)', () => {
  const sources = walkTsFiles(join(PACKAGES_DIR, 'engine-core', 'src'));

  it('has source files to check', () => {
    expect(sources.length).toBeGreaterThan(0);
  });

  it.each([
    ['pixi.js', /from\s+['"]pixi\.js/],
    ['a Node built-in', /from\s+['"]node:/],
    ['the DOM', /\b(?:document|window|localStorage|HTMLCanvasElement)\b/],
    ['process/Buffer', /\b(?:process\.env|Buffer\.)/],
  ])('never touches %s', (_label, pattern) => {
    const offenders = sources.filter((file) =>
      pattern.test(stripComments(readFileSync(file, 'utf8'))),
    );
    expect(offenders.map((f) => f.slice(REPO_ROOT.length + 1))).toEqual([]);
  });

  it('the scan actually detects a violation when one exists', () => {
    // Guard the guard: a stripper bug would silently turn this suite green.
    const planted = stripComments('const x = 1; // ok\nconst el = document.body;\n');
    expect(/\bdocument\b/.test(planted)).toBe(true);
    expect(/\bdocument\b/.test(stripComments('// mentions document in prose\n'))).toBe(false);
  });
});
