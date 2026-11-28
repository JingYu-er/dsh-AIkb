import { execFileSync } from 'node:child_process';

const MAX_PACKED_BYTES = 1_500_000;
const MAX_UNPACKED_BYTES = 5_000_000;
const MAX_FILES = 600;

function readPack() {
  const npmCli = process.env.npm_execpath;
  const raw = npmCli
    ? execFileSync(process.execPath, [npmCli, 'pack', '--dry-run', '--json'], { encoding: 'utf8' })
    : execFileSync('npm', ['pack', '--dry-run', '--json'], { encoding: 'utf8', shell: process.platform === 'win32' });
  const [info] = JSON.parse(raw);
  return { name: info.name, version: info.version, files: info.files?.length ?? 0, packed: info.size, unpacked: info.unpackedSize };
}

const info = readPack();
const failures = [];
if (info.packed > MAX_PACKED_BYTES) failures.push('packed ' + info.packed + ' B > ' + MAX_PACKED_BYTES + ' B');
if (info.unpacked > MAX_UNPACKED_BYTES) failures.push('unpacked ' + info.unpacked + ' B > ' + MAX_UNPACKED_BYTES + ' B');
if (info.files > MAX_FILES) failures.push('files ' + info.files + ' > ' + MAX_FILES);

console.log(info.name + '@' + info.version);
console.log('files    ' + info.files + ' / ' + MAX_FILES);
console.log('packed   ' + info.packed + ' B (' + (info.packed / 1024).toFixed(1) + ' KiB) / ' + MAX_PACKED_BYTES + ' B');
console.log('unpacked ' + info.unpacked + ' B (' + (info.unpacked / 1024).toFixed(1) + ' KiB) / ' + MAX_UNPACKED_BYTES + ' B');
if (failures.length > 0) {
  console.error('package size guard failed: ' + failures.join('; '));
  process.exit(1);
}