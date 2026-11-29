#!/usr/bin/env node
/**
 * dsh-AIkb installer.
 *
 * Registers this checkout in a DeepSeek Harness profile, then writes the
 * machine-specific config the plugin cannot guess:
 *
 *   1. <profile>/package.json       dependency + bundle entry
 *   2. <profile>/cordis.patch.yml   dsh-aikb block (vault, workspace, writes)
 *   3. ~/.dsh-aikb/config.json      vault registration (optional, on by default)
 *
 * It is deliberately dependency-free: a user may run it before npm install.
 * Every file is backed up before it is rewritten; --dry-run prints the plan.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';

const PLUGIN_NAME = 'dsh-aikb';
const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const IS_WINDOWS = process.platform === 'win32';
const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);

function usage() {
  return [
    'dsh-AIkb installer',
    '',
    'Usage:',
    '  node scripts/install.mjs [options]',
    '',
    'Options:',
    '  --profile <name|path>   DSH profile under ~/.dsh/profiles, or a direct path',
    '  --profile-dir <path>    Alias for --profile',
    '  --vault <path>          Obsidian vault (a directory containing .obsidian/)',
    '  --workspace <path>      Runtime root; venv and models live under <path>/.kb',
    '  --allow-writes          Enable kb_ingest / kb_compile / kb_promote',
    '  --read-only             Keep writes disabled',
    '  --promote-dir <dir>     Vault-relative kb_promote destination',
    '  --dsh-home <path>       DSH home (default: ~/.dsh or $DSH_HOME)',
    '  --no-config             Do not touch ~/.dsh-aikb/config.json',
    '  --activate              Make the given vault active in the config',
    '  --skip-vault-check      Allow a directory without .obsidian/',
    '  --skip-install          Do not run pnpm install',
    '  --skip-build            Do not build dist/ when it is missing',
    '  --dry-run               Print the plan without writing anything',
    '  --yes                   Non-interactive; use defaults and fail if ambiguous',
    '  --help                  Show this help',
  ].join('\n');
}

function fail(message) {
  console.error('dsh-AIkb installer: ' + message);
  process.exit(1);
}

function parseArgs(argv) {
  const out = {
    profile: '',
    vault: '',
    workspace: '',
    allowWrites: undefined,
    promoteDir: undefined,
    dshHome: '',
    noConfig: false,
    activate: false,
    skipVaultCheck: false,
    skipInstall: false,
    skipBuild: false,
    dryRun: false,
    yes: false,
    help: false,
  };
  const value = (i, name) => {
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) fail(name + ' needs a value');
    return next;
  };
  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    if (arg === '--help' || arg === '-h') { out.help = true; continue; }
    if (arg === '--dry-run') { out.dryRun = true; continue; }
    if (arg === '--yes' || arg === '-y') { out.yes = true; continue; }
    if (arg === '--allow-writes') { out.allowWrites = true; continue; }
    if (arg === '--read-only') { out.allowWrites = false; continue; }
    if (arg === '--no-config') { out.noConfig = true; continue; }
    if (arg === '--activate') { out.activate = true; continue; }
    if (arg === '--skip-vault-check') { out.skipVaultCheck = true; continue; }
    if (arg === '--skip-install') { out.skipInstall = true; continue; }
    if (arg === '--skip-build') { out.skipBuild = true; continue; }
    const eq = arg.indexOf('=');
    let inline;
    if (eq > 0) { inline = arg.slice(eq + 1); arg = arg.slice(0, eq); }
    const take = () => inline !== undefined ? inline : value(i++, arg);
    if (arg === '--profile' || arg === '--profile-dir') out.profile = take();
    else if (arg === '--vault') out.vault = take();
    else if (arg === '--workspace') out.workspace = take();
    else if (arg === '--promote-dir') out.promoteDir = take();
    else if (arg === '--dsh-home') out.dshHome = take();
    else fail('unknown option ' + arg + ' (try --help)');
  }
  return out;
}

function resolveHome(opts) {
  const explicit = opts.dshHome || process.env.DSH_HOME || '';
  return path.resolve(explicit || path.join(homedir(), '.dsh'));
}

function listProfiles(dshHome) {
  const dir = path.join(dshHome, 'profiles');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, dir: path.join(dir, entry.name) }))
    .filter((entry) => existsSync(path.join(entry.dir, 'package.json')));
}

function indentOf(line) {
  const match = line.match(/^( *)/);
  return match ? match[1].length : 0;
}

function yamlScalar(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  return JSON.stringify(String(value));
}

function parseScalar(raw) {
  const text = raw.trim();
  if (text === '') return '';
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^-?\d+$/.test(text)) return Number(text);
  if (text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text); } catch { return text.slice(1, -1); }
  }
  if (text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replace(/''/g, "'");
  return text;
}

function findEntry(lines) {
  const re = /^(\s*)-\s+id:\s*(?:"dsh-aikb"|'dsh-aikb'|dsh-aikb)\s*(?:#.*)?$/;
  const hits = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(re);
    if (match) hits.push({ start: i, indent: match[1].length });
  }
  if (hits.length === 0) return undefined;
  const hit = hits[hits.length - 1];
  let end = hit.start + 1;
  while (end < lines.length) {
    const line = lines[end];
    if (/^\s*-\s+/.test(line) && indentOf(line) <= hit.indent) break;
    if (line.trim() !== '' && indentOf(line) <= hit.indent && !line.trim().startsWith('#')) break;
    end += 1;
  }
  return { ...hit, end, duplicates: hits.length - 1 };
}

function entryConfig(lines, entry) {
  const configIndent = entry.indent + 2;
  let configIdx = -1;
  for (let i = entry.start + 1; i < entry.end; i += 1) {
    if (indentOf(lines[i]) === configIndent && /^config:\s*$/.test(lines[i].trim())) { configIdx = i; break; }
    if (indentOf(lines[i]) === configIndent && /^config:\s*\S/.test(lines[i].trim())) {
      fail('profile patch has an inline config for ' + PLUGIN_NAME + '; edit that block by hand first');
    }
  }
  if (configIdx < 0) return {};
  const values = {};
  for (let i = configIdx + 1; i < entry.end; i += 1) {
    const line = lines[i];
    if (line.trim() === '') continue;
    if (indentOf(line) <= configIndent) break;
    if (indentOf(line) !== configIndent + 2) continue;
    const match = line.match(/^\s+([A-Za-z0-9_.-]+):\s*(.*)$/);
    if (match) values[match[1]] = parseScalar(match[2]);
  }
  return values;
}

function updateYaml(text, config) {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text === '' ? [] : text.split(/\r?\n/);
  const entry = findEntry(lines);
  const writes = Object.entries(config).filter(([, value]) => value !== undefined);
  if (writes.length === 0) return text;

  if (!entry) {
    const block = ['- id: dsh-aikb', '  name: dsh-aikb', '  config:'];
    for (const [key, value] of writes) block.push('    ' + key + ': ' + yamlScalar(value));
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();
    if (lines.length > 0) lines.push('');
    lines.push(...block, '');
    return lines.join(eol);
  }

  const warnings = [];
  if (entry.duplicates > 0) warnings.push('found ' + (entry.duplicates + 1) + ' ' + PLUGIN_NAME + ' blocks; updated the last one');
  const configIndent = entry.indent + 2;
  let configIdx = -1;
  for (let i = entry.start + 1; i < entry.end; i += 1) {
    if (indentOf(lines[i]) === configIndent && /^config:\s*$/.test(lines[i].trim())) { configIdx = i; break; }
  }
  if (configIdx < 0) {
    let insertAt = entry.end;
    while (insertAt > entry.start + 1 && lines[insertAt - 1].trim() === '') insertAt -= 1;
    const block = [' '.repeat(configIndent) + 'config:'];
    for (const [key, value] of writes) block.push(' '.repeat(configIndent + 2) + key + ': ' + yamlScalar(value));
    lines.splice(insertAt, 0, ...block);
    return { text: lines.join(eol), warnings };
  }

  let configEnd = configIdx + 1;
  while (configEnd < entry.end) {
    const line = lines[configEnd];
    if (line.trim() === '') { configEnd += 1; continue; }
    if (indentOf(line) <= configIndent) break;
    configEnd += 1;
  }
  let insertAt = configEnd;
  while (insertAt > configIdx + 1 && lines[insertAt - 1].trim() === '') insertAt -= 1;

  for (const [key, value] of writes) {
    const keyRe = new RegExp('^\\s+' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*(.*)$');
    let replaced = false;
    for (let i = configIdx + 1; i < configEnd; i += 1) {
      if (indentOf(lines[i]) !== configIndent + 2) continue;
      const match = lines[i].match(keyRe);
      if (!match) continue;
      lines[i] = ' '.repeat(configIndent + 2) + key + ': ' + yamlScalar(value);
      replaced = true;
      break;
    }
    if (!replaced) {
      lines.splice(insertAt, 0, ' '.repeat(configIndent + 2) + key + ': ' + yamlScalar(value));
      insertAt += 1;
    }
  }
  return { text: lines.join(eol), warnings };
}

function readKbConfig(file) {
  if (!existsSync(file)) return { exists: false, value: undefined, error: undefined };
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { exists: true, value: undefined, error: 'not a JSON object' };
    }
    return { exists: true, value: parsed, error: undefined };
  } catch (error) {
    return { exists: true, value: undefined, error: String(error) };
  }
}

function slugId(name, taken) {
  const base = name.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'vault';
  if (!taken.includes(base)) return base;
  for (let i = 2; i < 1000; i += 1) {
    const candidate = base + '-' + i;
    if (!taken.includes(candidate)) return candidate;
  }
  return base + '-' + Date.now().toString(36);
}

function samePath(a, b) {
  const left = path.resolve(a);
  const right = path.resolve(b);
  return IS_WINDOWS ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function addVaultToConfig(raw, vaultDir, activate) {
  const config = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const vaults = Array.isArray(config.vaults) ? config.vaults.filter((v) => v && typeof v === 'object' && typeof v.dir === 'string') : [];
  const existing = vaults.find((v) => samePath(v.dir, vaultDir));
  let added = false;
  let id = existing && typeof existing.id === 'string' ? existing.id : '';
  if (!existing) {
    const taken = vaults.map((v) => (typeof v.id === 'string' ? v.id : '')).filter(Boolean);
    id = slugId(path.basename(vaultDir), taken);
    vaults.push({ id, name: path.basename(vaultDir), dir: path.resolve(vaultDir) });
    added = true;
  }
  config.version = 2;
  config.vaults = vaults;
  if (activate || !config.activeVault || !vaults.some((v) => v.id === config.activeVault)) config.activeVault = id;
  return { config, added, id };
}

function ensureBuilt(opts) {
  const dist = path.join(PLUGIN_ROOT, 'dist', 'index.js');
  if (existsSync(dist)) return;
  if (opts.skipBuild) fail('dist/index.js is missing; run npm install && npm run build, or drop --skip-build');
  console.log('dist/index.js is missing; building the plugin first...');
  if (!existsSync(path.join(PLUGIN_ROOT, 'node_modules', 'typescript'))) {
    const install = spawnSync(IS_WINDOWS ? 'npm.cmd' : 'npm', ['install', '--ignore-scripts'], { cwd: PLUGIN_ROOT, stdio: 'inherit', shell: IS_WINDOWS });
    if (install.status !== 0) fail('npm install failed; fix the error above and re-run');
  }
  const build = spawnSync(IS_WINDOWS ? 'npm.cmd' : 'npm', ['run', 'build'], { cwd: PLUGIN_ROOT, stdio: 'inherit', shell: IS_WINDOWS });
  if (build.status !== 0) fail('npm run build failed; fix the error above and re-run');
}

function detectPnpm() {
  for (const candidate of ['pnpm', 'corepack']) {
    const args = candidate === 'corepack' ? ['pnpm', '--version'] : ['--version'];
    const result = spawnSync(IS_WINDOWS ? candidate + '.cmd' : candidate, args, { encoding: 'utf8', shell: IS_WINDOWS, timeout: 20000 });
    if (result.status === 0) return { command: candidate, prefix: candidate === 'corepack' ? ['pnpm'] : [] };
  }
  return undefined;
}

function runPnpmInstall(profileDir) {
  const pnpm = detectPnpm();
  if (!pnpm) fail('pnpm was not found; run "corepack enable" or install pnpm, then "pnpm install" in ' + profileDir);
  console.log('Running pnpm install in ' + profileDir);
  const result = spawnSync(IS_WINDOWS ? pnpm.command + '.cmd' : pnpm.command, [...pnpm.prefix, 'install'], { cwd: profileDir, stdio: 'inherit', shell: IS_WINDOWS });
  if (result.status !== 0) fail('pnpm install failed; the profile files were updated, fix the error and run pnpm install again');
}

function writeAtomic(file, content) {
  const tmp = file + '.dsh-aikb-tmp-' + process.pid;
  writeFileSync(tmp, content, 'utf8');
  renameSync(tmp, file);
}

function backup(file) {
  if (!existsSync(file)) return '';
  const target = file + '.dsh-aikb-' + STAMP + '.bak';
  copyFileSync(file, target);
  return target;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(usage()); return; }

  const dshHome = resolveHome(opts);
  const profiles = listProfiles(dshHome);

  if (!process.stdin.isTTY && !opts.yes) fail('stdin is not a TTY; pass --yes plus --profile/--vault, or run interactively');
  const rl = opts.yes ? undefined : createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (question) => rl ? (await rl.question(question)).trim() : '';
  try {
    let profile;
    if (opts.profile) {
      const direct = path.resolve(opts.profile);
      profile = existsSync(path.join(direct, 'package.json')) ? { name: path.basename(direct), dir: direct } : profiles.find((p) => p.name === opts.profile);
      if (!profile) fail('profile not found: ' + opts.profile + ' (known: ' + profiles.map((p) => p.name).join(', ') + ')');
    } else if (profiles.length === 1) {
      profile = profiles[0];
    } else {
      if (opts.yes) fail('several profiles exist; pass --profile <name> (' + profiles.map((p) => p.name).join(', ') + ')');
      console.log('DSH profiles:');
      profiles.forEach((p, index) => console.log('  ' + (index + 1) + '. ' + p.name));
      const answer = await ask('Select a profile [1]: ');
      const chosen = answer === '' ? 1 : Number(answer);
      if (!Number.isInteger(chosen) || chosen < 1 || chosen > profiles.length) fail('invalid profile selection');
      profile = profiles[chosen - 1];
    }
    const profilePkgPath = path.join(profile.dir, 'package.json');
    const profilePatchPath = path.join(profile.dir, 'cordis.patch.yml');
    let profilePkg;
    try { profilePkg = JSON.parse(readFileSync(profilePkgPath, 'utf8')); } catch (error) { fail('cannot read ' + profilePkgPath + ': ' + error); }
    if (!profilePkg.dsh || !profilePkg.dsh.profile) fail(profilePkgPath + ' is not a DSH profile (missing dsh.profile)');

    const patchText = existsSync(profilePatchPath) ? readFileSync(profilePatchPath, 'utf8') : '';
    const patchLines = patchText === '' ? [] : patchText.split(/\r?\n/);
    const patchEntry = findEntry(patchLines);
    const patchConfig = patchEntry ? entryConfig(patchLines, patchEntry) : {};

    const kbConfigPath = process.env.KB_CONFIG && process.env.KB_CONFIG.trim() !== ''
      ? path.resolve(process.env.KB_CONFIG.trim())
      : path.join(homedir(), '.dsh-aikb', 'config.json');
    const kbState = readKbConfig(kbConfigPath);
    if (kbState.error) fail('cannot read ' + kbConfigPath + ': ' + kbState.error + '; fix or move that file first');
    const kbRaw = kbState.value;
    const knownVaults = kbRaw && Array.isArray(kbRaw.vaults)
      ? kbRaw.vaults.filter((v) => v && typeof v === 'object' && typeof v.dir === 'string' && v.dir.trim() !== '')
      : [];

    let vaultDir = opts.vault ? path.resolve(opts.vault) : '';
    if (vaultDir === '' && patchConfig.vaultPath && typeof patchConfig.vaultPath === 'string') vaultDir = path.resolve(patchConfig.vaultPath);
    if (vaultDir === '' && knownVaults.length > 0) {
      const active = kbRaw && typeof kbRaw.activeVault === 'string' ? kbRaw.activeVault : '';
      const chosen = knownVaults.find((v) => v.id === active) || knownVaults[0];
      vaultDir = path.resolve(chosen.dir);
    }
    if (vaultDir === '') {
      let cursor = process.cwd();
      for (;;) {
        if (existsSync(path.join(cursor, '.obsidian'))) { vaultDir = cursor; break; }
        const parent = path.dirname(cursor);
        if (parent === cursor) break;
        cursor = parent;
      }
    }
    if (vaultDir === '') {
      if (opts.yes) fail('no vault found; pass --vault <path to an Obsidian vault>');
      const answer = await ask('Path to your Obsidian vault: ');
      if (answer === '') fail('a vault is required');
      vaultDir = path.resolve(answer);
    }
    if (!existsSync(vaultDir)) fail('vault does not exist: ' + vaultDir);
    if (!statSync(vaultDir).isDirectory()) fail('vault is not a directory: ' + vaultDir);
    if (!opts.skipVaultCheck && !existsSync(path.join(vaultDir, '.obsidian'))) {
      fail('not an Obsidian vault (no .obsidian/): ' + vaultDir + '; pass --skip-vault-check to override');
    }

    const configToolchain = kbRaw && typeof kbRaw.toolchainDir === 'string' ? kbRaw.toolchainDir : '';
    let workspaceRoot = opts.workspace ? path.resolve(opts.workspace) : '';
    if (workspaceRoot === '' && typeof patchConfig.workspaceRoot === 'string' && patchConfig.workspaceRoot !== '') workspaceRoot = path.resolve(patchConfig.workspaceRoot);
    if (workspaceRoot === '' && configToolchain !== '') workspaceRoot = path.dirname(path.resolve(configToolchain));
    if (workspaceRoot === '') workspaceRoot = path.join(homedir(), '.dsh-aikb', 'workspace');

    let allowWrites = opts.allowWrites;
    if (allowWrites === undefined) {
      allowWrites = kbRaw && typeof kbRaw.allowWrites === 'boolean' ? kbRaw.allowWrites : (typeof patchConfig.allowWrites === 'boolean' ? patchConfig.allowWrites : false);
    }
    if (opts.allowWrites === undefined && opts.yes === false && rl) {
      const answer = await ask('Enable writes (kb_ingest / kb_compile / kb_promote)? [' + (allowWrites ? 'Y/n' : 'y/N') + ']: ');
      if (answer !== '') allowWrites = /^(y|yes|是)$/i.test(answer);
    }

    let promoteDir = opts.promoteDir;
    if (promoteDir === undefined) {
      promoteDir = typeof patchConfig.promoteDir === 'string' ? patchConfig.promoteDir : (kbRaw && typeof kbRaw.promoteDir === 'string' ? kbRaw.promoteDir : '');
    }

    const packageSpec = 'link:' + PLUGIN_ROOT.replace(/\\/g, '/');
    const patchConfigWrites = {
      allowWrites,
      vaultPath: vaultDir.replace(/\\/g, '/'),
      workspaceRoot: workspaceRoot.replace(/\\/g, '/'),
      ...(promoteDir !== '' ? { promoteDir } : {}),
    };
    const yamlResult = updateYaml(patchText, patchConfigWrites);
    const newPatch = typeof yamlResult === 'string' ? yamlResult : yamlResult.text;
    const yamlWarnings = typeof yamlResult === 'string' ? [] : yamlResult.warnings;

    const newPkg = JSON.parse(JSON.stringify(profilePkg));
    newPkg.dependencies = newPkg.dependencies && typeof newPkg.dependencies === 'object' ? newPkg.dependencies : {};
    newPkg.dependencies[PLUGIN_NAME] = packageSpec;
    newPkg.dsh.profile.bundles = Array.isArray(newPkg.dsh.profile.bundles) ? newPkg.dsh.profile.bundles : [];
    const bundleAdded = !newPkg.dsh.profile.bundles.includes(PLUGIN_NAME);
    if (bundleAdded) newPkg.dsh.profile.bundles.push(PLUGIN_NAME);
    const newPkgText = JSON.stringify(newPkg, null, 2) + '\n';

    let newKbConfig;
    let vaultAdded = false;
    if (!opts.noConfig) {
      const added = addVaultToConfig(kbRaw, vaultDir, opts.activate);
      newKbConfig = added.config;
      vaultAdded = added.added;
      if (!Array.isArray(newKbConfig.vaults)) newKbConfig.vaults = [];
      if (typeof newKbConfig.version !== 'number') newKbConfig.version = 2;
      if (typeof newKbConfig.toolchainDir !== 'string' || newKbConfig.toolchainDir === '') newKbConfig.toolchainDir = path.join(workspaceRoot, '.kb');
      if (typeof newKbConfig.pythonPath !== 'string' || newKbConfig.pythonPath === '') newKbConfig.pythonPath = 'python';
      if (typeof newKbConfig.pythonMirror !== 'string' || newKbConfig.pythonMirror === '') newKbConfig.pythonMirror = 'https://pypi.tuna.tsinghua.edu.cn/simple';
      newKbConfig.allowWrites = allowWrites;
      if (promoteDir !== '') newKbConfig.promoteDir = promoteDir;
    }

    console.log('dsh-AIkb installer');
    console.log('  plugin    ' + PLUGIN_ROOT);
    console.log('  profile   ' + profile.name + ' (' + profile.dir + ')');
    console.log('  vault     ' + vaultDir);
    console.log('  workspace ' + workspaceRoot);
    console.log('  writes    ' + (allowWrites ? 'on' : 'off'));
    console.log('  bundle    ' + (bundleAdded ? 'added' : 'already present'));
    console.log('  config    ' + (opts.noConfig ? 'left untouched' : (vaultAdded ? 'vault added' : 'vault already registered')));
    for (const warning of yamlWarnings) console.log('  warning   ' + warning);
    if (opts.dryRun) { console.log('dry run: no files changed'); return; }

    ensureBuilt(opts);
    mkdirSync(workspaceRoot, { recursive: true });

    const pkgBackup = backup(profilePkgPath);
    const patchBackup = patchText === '' ? '' : backup(profilePatchPath);
    writeAtomic(profilePkgPath, newPkgText);
    writeAtomic(profilePatchPath, newPatch);
    console.log('updated ' + profilePkgPath + (pkgBackup ? ' (backup: ' + path.basename(pkgBackup) + ')' : ''));
    console.log('updated ' + profilePatchPath + (patchBackup ? ' (backup: ' + path.basename(patchBackup) + ')' : ''));

    if (!opts.noConfig) {
      const kbBackup = backup(kbConfigPath);
      newKbConfig.allowWrites = allowWrites;
      mkdirSync(path.dirname(kbConfigPath), { recursive: true });
      writeAtomic(kbConfigPath, JSON.stringify(newKbConfig, null, 2) + '\n');
      console.log('updated ' + kbConfigPath + (kbBackup ? ' (backup: ' + path.basename(kbBackup) + ')' : ''));
    }

    if (opts.skipInstall) {
      console.log('skipped pnpm install; run it in ' + profile.dir + ' before restarting DSH');
    } else {
      runPnpmInstall(profile.dir);
    }
    console.log('');
    console.log('Done. Restart DeepSeek Harness, then open the knowledge base from the left rail.');
  } finally {
    if (rl) rl.close();
  }
}

main().catch((error) => fail(error && error.stack ? error.stack : String(error)));
