import { resolve } from 'node:path';
import { runRelease } from './release.mjs';
import { experimentalMacAssets } from './github.mjs';

if (process.argv[2] === 'verify') {
  const [, outputRoot, version, revision, platform = 'macos-x64'] = process.argv.slice(2);
  if (!outputRoot || !/^\d+\.\d+\.\d+$/.test(version ?? '') || !/^[a-f0-9]{40}$/.test(revision ?? '')) {
    throw Error('Use experimental-mac.mjs verify <output root> X.Y.Z <source commit> [macos-x64|macos-arm64].');
  }
  const assets = await experimentalMacAssets(outputRoot, `v${version}`, revision, {}, platform);
  console.log(JSON.stringify(assets.map(({ name, sha256 }) => ({ name, sha256 }))));
} else {
  const [version, outputRoot, selected] = process.argv.slice(2);
  if (process.platform !== 'darwin' || !['x64', 'arm64'].includes(process.arch) || !/^\d+\.\d+\.\d+$/.test(version ?? '') || !outputRoot || (selected && !['installer', 'desktop'].includes(selected))) {
    throw Error('Use experimental-mac.mjs X.Y.Z <output root> [installer|desktop] on an Intel or Apple Silicon Mac.');
  }
  for (const product of selected ? [selected] : ['installer', 'desktop']) {
    await runRelease({ repository: resolve(import.meta.dirname, '../..'), product, platform: 'native',
      version, outputRoot: resolve(outputRoot), experimentalMac: true, force: true });
  }
}
