import test from 'node:test';
import assert from 'node:assert/strict';
import { describe, renderInstallerCard } from './package-list.mjs';

test('the experimental Mac installer card identifies its platform and links to setup guidance', () => {
  const asset = { product: 'installer', platform: 'macos-x64', filename: '127vaults-installer-0.1.25-macos-x64.tar.gz',
    label: 'installer (experimental) / macos-x64 / installer.tar.gz', sizeBytes: 1024, sha256: 'a'.repeat(64) };
  const document = { createElement: tag => ({ tag, children: [], attributes: {},
    append(...children) { this.children.push(...children); },
    setAttribute(name, value) { this.attributes[name] = value; },
  }) };
  const button = document.createElement('button');
  const card = renderInstallerCard(asset, button, document);
  assert.equal(describe(asset).experimental, true);
  assert.ok(card.children.some(child => child.textContent === 'macOS · Experimental'));
  assert.ok(card.children.some(child => child.href === 'https://127vaults.com/setup-guide#macos'));
  assert.equal(button.textContent, 'Download for macOS');
  assert.equal(describe({ ...asset, label: 'installer / windows / installer.zip' }).experimental, false);
});
