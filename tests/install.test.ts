/** The installer must update profile JSON/YAML idempotently and register a vault. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.cwd();
const cli = join(root, 'scripts', 'install.mjs');

function fixture(patch: string, config?: Record<string, unknown>): {
  dir: string;
  profile: string;
  vault: string;
  workspace: string;
  configPath: string;
} {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-aikb-install-'));
  const profile = join(dir, 'profile');
  const vault = join(dir, 'MyVault');
  const workspace = join(dir, 'workspace');
  const configPath = join(dir, 'kb-config.json');
  mkdirSync(profile, { recursive: true });
  mkdirSync(join(vault, '.obsidian'), { recursive: true });
  writeFileSync(join(profile, 'package.json'), JSON.stringify({
    name: 'dsh-profile-test',
    private: true,
    dependencies: {},
    dsh: { profile: { bundles: ['@deepseek-ai/dsh-base'] } },
  }, null, 2) + '\n');
  writeFileSync(join(profile, 'cordis.patch.yml'), patch);
  if (config !== undefined) writeFileSync(configPath, JSON.stringify(config, null, 2) + '\n');
  return { dir, profile, vault, workspace, configPath };
}

function install(f: ReturnType<typeof fixture>, extra: string[] = [], env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync(process.execPath, [
    cli,
    '--profile-dir', f.profile,
    '--vault', f.vault,
    '--workspace', f.workspace,
    '--dsh-home', join(f.dir, 'dsh-home'),
    '--skip-install',
    '--skip-build',
    '--yes',
    ...extra,
  ], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
  assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
  return result;
}

function profile(f: ReturnType<typeof fixture>) {
  return {
    pkg: JSON.parse(readFileSync(join(f.profile, 'package.json'), 'utf8')),
    patch: readFileSync(join(f.profile, 'cordis.patch.yml'), 'utf8'),
  };
}

test('installer adds the dependency, bundle and a patch block once', () => {
  const f = fixture('- id: ui-settings\n  config:\n    enabled: false\n');
  const dry = install(f, ['--dry-run', '--no-config', '--allow-writes']);
  assert.match(dry.stdout, /dry run: no files changed/);
  assert.doesNotMatch(profile(f).patch, /id: dsh-aikb/);

  install(f, ['--no-config', '--allow-writes']);
  const first = profile(f);
  assert.equal(first.pkg.dependencies['dsh-aikb'], 'link:' + root.replace(/\\/g, '/'));
  assert.deepEqual(first.pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-aikb']);
  assert.match(first.patch, /^- id: ui-settings/m);
  assert.equal((first.patch.match(/^\s*-\s+id:\s*dsh-aikb/gm) ?? []).length, 1);
  assert.match(first.patch, /allowWrites: true/);
  assert.match(first.patch, new RegExp('vaultPath: "' + f.vault.replace(/\\/g, '/').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"'));
  assert.ok(readdirSync(f.profile).some((name) => name.includes('.dsh-aikb-') && name.endsWith('.bak')));

  install(f, ['--no-config', '--allow-writes']);
  const second = profile(f);
  assert.equal((second.patch.match(/^\s*-\s+id:\s*dsh-aikb/gm) ?? []).length, 1);
  assert.deepEqual(second.pkg.dsh.profile.bundles, ['@deepseek-ai/dsh-base', 'dsh-aikb']);
});

test('installer updates an existing block without losing its other config', () => {
  const f = fixture([
    '- id: dsh-aikb',
    '  name: dsh-aikb',
    '  config:',
    '    allowWrites: false',
    '    promoteDir: "学习/笔记"',
    '    pythonPath: py',
    '',
  ].join('\n'));
  install(f, ['--no-config', '--allow-writes']);
  const { patch } = profile(f);
  assert.match(patch, /allowWrites: true/);
  assert.match(patch, /promoteDir: "学习\/笔记"/);
  assert.match(patch, /pythonPath: py/);
  assert.equal((patch.match(/^\s*-\s+id:\s*dsh-aikb/gm) ?? []).length, 1);
  assert.match(patch, /workspaceRoot: "/);
});

test('installer registers the vault in the KB config without changing the active one', () => {
  const oldVault = join(tmpdir(), 'dsh-aikb-existing-vault');
  mkdirSync(join(oldVault, '.obsidian'), { recursive: true });
  const f = fixture('- id: ui-settings\n  config:\n    enabled: false\n', {
    version: 2,
    vaults: [{ id: 'a', name: 'Existing', dir: oldVault }],
    activeVault: 'a',
    toolchainDir: join(tmpdir(), 'dsh-aikb-toolchain', '.kb'),
    allowWrites: false,
    keepMe: 'yes',
  });
  install(f, ['--allow-writes'], { KB_CONFIG: f.configPath });
  const config = JSON.parse(readFileSync(f.configPath, 'utf8'));
  assert.equal(config.version, 2);
  assert.equal(config.vaults.length, 2);
  assert.equal(config.activeVault, 'a');
  assert.equal(config.keepMe, 'yes');
  assert.equal(config.allowWrites, true);
  assert.ok(config.vaults.some((v: { dir: string }) => v.dir === f.vault));
});
