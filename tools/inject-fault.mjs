#!/usr/bin/env node
/**
 * Deliberate corruption, for proving the harness detects it.
 *
 * A verification suite that has only ever seen healthy input tells you nothing:
 * it might be green because everything is fine, or green because it checks
 * nothing. Gate s06 injects each of these faults, asserts the gate that *should*
 * catch it does, and asserts the gates that should be indifferent stay green.
 *
 *   node tools/inject-fault.mjs apply  <fault>
 *   node tools/inject-fault.mjs revert <fault>
 *   node tools/inject-fault.mjs revert-all
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BACKUP_DIR = join(ROOT, 'tmp', 'fault-backup');

const FAULTS = {
  /**
   * Serve the wrong artwork for one symbol. Changes pixels, changes no number.
   * Since S7 the pack is generated PNGs, so the fault swaps one symbol's bitmap
   * for another's rather than editing SVG source.
   */
  texture: {
    file: 'packages/presentation/assets/classic-5x3/sym-h1.png',
    donor: 'packages/presentation/assets/classic-5x3/sym-h2.png',
    binary: true,
    describes: 'serve the ANUBIS bitmap in place of PHARAOH',
    expect: 'the visual regression gate',
  },
  /** Change one payout. Changes numbers, and therefore every scenario. */
  payout: {
    file: 'examples/classic-5x3.json',
    describes: 'reduce the H1 five-of-a-kind payout by one coin',
    expect: 'the golden corpus gate',
    apply(text) {
      const spec = JSON.parse(text);
      const entry = spec.paytable.find((e) => e.symbolId === 'H1');
      if (!entry || entry.payouts['5'] !== 1000) {
        throw new Error('classic-5x3 H1 five-of-a-kind is not 1000 — this fault needs updating');
      }
      entry.payouts['5'] = 999;
      return `${JSON.stringify(spec, null, 2)}\n`;
    },
  },
};

function backupPath(name) {
  return join(BACKUP_DIR, `${name}__${basename(FAULTS[name].file)}`);
}

function apply(name) {
  const fault = FAULTS[name];
  if (!fault) throw new Error(`unknown fault "${name}" (have: ${Object.keys(FAULTS).join(', ')})`);
  const target = join(ROOT, fault.file);
  const backup = backupPath(name);

  if (existsSync(backup)) {
    throw new Error(`fault "${name}" is already applied — revert it before applying again`);
  }
  mkdirSync(BACKUP_DIR, { recursive: true });
  copyFileSync(target, backup);
  if (fault.binary) {
    const donor = join(ROOT, fault.donor);
    if (!existsSync(donor))
      throw new Error(`fault "${name}" needs ${fault.donor}, which is missing`);
    if (readFileSync(donor).equals(readFileSync(target))) {
      throw new Error(`fault "${name}" is a no-op: ${fault.file} and ${fault.donor} are identical`);
    }
    copyFileSync(donor, target);
  } else {
    writeFileSync(target, fault.apply(readFileSync(target, 'utf8')));
  }

  process.stdout.write(
    `applied fault "${name}": ${fault.describes}\n  file:   ${fault.file}\n  expect: ${fault.expect} to fail\n`,
  );
}

function revert(name) {
  const fault = FAULTS[name];
  if (!fault) throw new Error(`unknown fault "${name}"`);
  const backup = backupPath(name);
  if (!existsSync(backup)) {
    process.stdout.write(`fault "${name}" was not applied; nothing to revert\n`);
    return;
  }
  copyFileSync(backup, join(ROOT, fault.file));
  rmSync(backup);
  process.stdout.write(`reverted fault "${name}"\n`);
}

function revertAll() {
  if (!existsSync(BACKUP_DIR)) return;
  for (const name of Object.keys(FAULTS)) revert(name);
  // Leave nothing behind that a later run would mistake for an active fault.
  if (readdirSync(BACKUP_DIR).length === 0) rmSync(BACKUP_DIR, { recursive: true, force: true });
}

const [command, name] = process.argv.slice(2);
try {
  if (command === 'apply') apply(name);
  else if (command === 'revert') revert(name);
  else if (command === 'revert-all') revertAll();
  else {
    process.stderr.write('usage: inject-fault.mjs apply|revert <fault> | revert-all\n');
    process.exitCode = 64;
  }
} catch (error) {
  process.stderr.write(`inject-fault: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
