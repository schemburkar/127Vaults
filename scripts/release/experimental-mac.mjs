import { resolve } from 'node:path';
import { runRelease } from './release.mjs';
import { experimentalMacAssets } from './github.mjs';

if (process.argv[2] === 'verify') {
  const [, outputRoot, version, revision] = process.argv.slice(2);
  if (!outputRoot || !/^\d+\.\d+\.\d+$/.test(version ?? '') || !/^[a-f0-9]{40}$/.test(revision ?? '')) {
    throw Error('Use experimental-mac.mjs verify <output root> X.Y.Z <source commit>.');
  }
  const assets = await experimentalMacAssets(outputRoot, `v${version}`, revision);
  console.log(JSON.stringify(assets.map(({ name, sha256 }) => ({ name, sha256 }))));
} else {
  const [version, outputRoot, selected] = process.argv.slice(2);
  if (process.platform !== 'darwin' || process.arch !== 'x64' || !/^\d+\.\d+\.\d+$/.test(version ?? '') || !outputRoot || (selected && !['installer', 'desktop'].includes(selected))) {
    throw Error('Use experimental-mac.mjs X.Y.Z <output root> [installer|desktop] on an Intel Mac.');
  }
  for (const product of selected ? [selected] : ['installer', 'desktop']) {
    await runRelease({ repository: resolve(import.meta.dirname, '../..'), product, platform: 'native',
      version, outputRoot: resolve(outputRoot), experimentalMac: true });
  }
}
