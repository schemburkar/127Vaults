import { spawn } from 'node:child_process';
import { access, copyFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const suffix = process.platform === 'win32' ? '.exe' : '';
const cargo = join(homedir(), '.cargo', 'bin', `cargo${suffix}`);
const generatorRoot = join(root, '.tools', 'wasm-bindgen');
const generator = join(generatorRoot, 'bin', `wasm-bindgen${suffix}`);
const version = '0.2.126';
const target = 'wasm32-unknown-unknown';
async function run(executable, args, capture = false) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd: root, windowsHide: true, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit' });
    let output = '';
    child.stdout?.on('data', chunk => { output += chunk; });
    child.on('error', () => reject(new Error('Build tool could not start. Check the Rust/wasm-bindgen installation.')));
    child.on('close', code => code === 0 ? resolve(output.trim()) : reject(new Error(`Build command failed (${code}).`)));
  });
}
try {
  const args = process.argv.slice(2);
  const provision = args.length === 1 && args[0] === '--provision';
  if (args.length && !provision) throw new Error('Usage: node scripts/build-fixture.mjs [--provision]');
  let compiler = cargo;
  try { await access(compiler); } catch { compiler = 'cargo'; }
  let installedVersion;
  try { installedVersion = await run(generator, ['--version'], true); }
  catch (error) {
    if (!provision) throw new Error('Cannot run the pinned generator. Run node scripts/build-fixture.mjs --provision.', { cause: error });
  }
  if (provision) {
    await run('rustup', ['target', 'add', target]);
    if (installedVersion !== `wasm-bindgen ${version}`) {
      await run(compiler, ['install', 'wasm-bindgen-cli', '--version', `=${version}`, '--locked', '--force', '--root', generatorRoot]);
    }
    installedVersion = await run(generator, ['--version'], true);
  }
  if (installedVersion !== `wasm-bindgen ${version}`) throw new Error(`Expected wasm-bindgen ${version}. Run node scripts/build-fixture.mjs --provision.`);
  console.log(installedVersion);
  await run(compiler, ['build', '--locked', '-p', 'vaults-browser-fixture', '--target', target, '--release']);
  await run(generator, ['--target', 'web', '--out-dir', 'apps/web/wasm', 'target/wasm32-unknown-unknown/release/vaults_browser_fixture.wasm']);
  await run(generator, ['--target', 'nodejs', '--out-dir', 'apps/server/wasm-auth', 'target/wasm32-unknown-unknown/release/vaults_browser_fixture.wasm']);
  await copyFile(join(root, 'apps/server/wasm-auth/vaults_browser_fixture.js'), join(root, 'apps/server/wasm-auth/vaults_browser_fixture.cjs'));
  console.log('Built Rust WASM fixture and disposable ECF1 bindings. Stable cryptographic formats remain disabled.');
} catch (error) { console.error(error.message); process.exitCode = 1; }
