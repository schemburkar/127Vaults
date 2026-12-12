import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { describe } from '../public-website/package-list.mjs';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('./trial.mjs', import.meta.url), 'utf8');
const startup = source.slice(0, source.indexOf('const base =')).replace(/^import .*;\r?\n/gm, '');

test('paid setup opens its subscription action before rendering downloads', async () => {
  const body=source.slice(source.indexOf('async function open()'),source.indexOf("\n$('trial-activate').addEventListener"));
  const nodes=new Map(),links=[];
  const node=id=>{if(!nodes.has(id))nodes.set(id,{hidden:true,textContent:'',after:link=>links.push(link),replaceChildren(){},addEventListener(){},setAttribute(){}});return nodes.get(id);};
  const context=vm.createContext({requestId:'a'.repeat(64),match:null,token:undefined,replacementIntent:false,
    api:async()=>({json:async()=>({billingAvailable:true,artifacts:[],sourceRevision:'review-source'})}),
    document:{createElement:()=>({append(){}})},$:node,status:()=>{},showInstaller:()=>{},showLicense:()=>{},renderPackages:()=>{}});
  await vm.runInContext(body+'\nopen();',context);
  assert.equal(node('trial-content').hidden,false);
  assert.equal(links.length,1);
  assert.equal(links[0].href,'/billing?request='+'a'.repeat(64));
  assert.equal(links[0].textContent,'Manage subscription, invoices and payment methods');
});

test('installer offers setup link controls only when a package is available', () => {
  const renderer = source.slice(source.indexOf('function showInstaller'), source.indexOf('let setupLinkTimer'));
  for (const [artifacts, available] of [[[ { product: 'installer', platform: 'macOS Intel' } ], true], [[{ product: 'server' }], false]]) {
    const nodes = new Map();
    const node = id => { if (!nodes.has(id)) nodes.set(id, {}); return nodes.get(id); };
    let reads = 0;
    vm.runInNewContext(renderer + '\nshowInstaller(record);', { $: node, describe, record: { artifacts }, loadInstallerLink: () => { reads++; } });
    assert.equal(node('trial-installer').hidden, !available);
    assert.equal(reads, Number(available));
    if (available) assert.equal(node('trial-installer-command').textContent, '# macOS (Terminal)\n./127vaults-install');
  }
});

test('copying a setup link uses the displayed value without generating another', async () => {
  const start = source.indexOf("$('copy-installer-invitation').addEventListener");
  const handler = source.slice(start, source.indexOf('function showLicense', start));
  let click;
  const copied = [], field = { value: new URL('/trial', 'https://manage.example').href };
  const nodes = { 'copy-installer-invitation': { addEventListener: (_, callback) => { click = callback; } },
    'installer-setup-value': field, 'installer-invitation-status': {} };
  vm.runInNewContext(handler, { $: id => nodes[id], navigator: { clipboard: { writeText: async value => copied.push(value) } } });
  await click();
  await click();
  assert.deepEqual(copied, [field.value, field.value]);
});

test('opening another invitation in the same tab reloads its document rather than retaining old packages', () => {
  const browser = new EventTarget(), paths = [];
  let reloads = 0;
  browser.location = { pathname: '/trial', hash: `#${'a'.repeat(64)}.${'A'.repeat(43)}`, reload() { reloads++; } };
  browser.history = { replaceState(_state, _title, path) { paths.push(path); browser.location.hash = ''; } };
  const context = vm.createContext({ URLSearchParams, window: browser, location: browser.location, history: browser.history });
  vm.runInContext(`${startup}\nglobalThis.parsed = match;`, context);
  assert.equal(context.parsed[1], 'a'.repeat(64));
  assert.deepEqual(paths, ['/trial'], 'the URL retains neither the bearer nor the navigation query');
  assert.equal(reloads, 0);
  browser.location.hash = `#${'b'.repeat(64)}.${'B'.repeat(43)}`;
  browser.dispatchEvent(new Event('hashchange'));
  assert.equal(reloads, 1, 'a new invitation must replace the old document and token');
  browser.location.hash = '';
  browser.dispatchEvent(new Event('hashchange'));
  assert.equal(reloads, 1, 'clearing the fragment must not create a reload loop');
});

test('invalid fragments remain invalid and are never sent as a query credential', () => {
  const browser = new EventTarget();
  browser.location = { pathname: '/trial', hash: '#invalid', reload() {} };
  browser.history = { replaceState(_state, _title, path) { assert.equal(path, '/trial'); } };
  const context = vm.createContext({ URLSearchParams, window: browser, location: browser.location, history: browser.history });
  vm.runInContext(`${startup}\nglobalThis.parsed = match;`, context);
  assert.equal(context.parsed, null);
});


test('a former operator-review URL never enables admin behavior on the customer site', () => {
  const browser = new EventTarget(), paths = [];
  browser.location = { pathname: '/trial', search: '?review=1', hash: '', reload() {} };
  browser.history = { replaceState(_state, _title, path) { paths.push(path); } };
  const context = vm.createContext({ URLSearchParams, window: browser, location: browser.location, history: browser.history });
  vm.runInContext(`${startup}\nglobalThis.parsed = match;`, context);
  assert.equal(context.parsed, null);
  assert.deepEqual(paths, ['/trial']);
  assert.ok(!source.includes('/api/access-admin/'));
});

test('a previous-release licence explains why retirement is blocked instead of asking for an old invitation', async () => {
  const start = source.indexOf('async function api(');
  const api = source.slice(start, source.indexOf('function showInstaller(', start));
  const context = vm.createContext({ base: '/api/trials/current', token: undefined,
    fetch: async () => new Response(JSON.stringify({ error: 'license_issuer_changed' }), { status: 409 }) });
  await assert.rejects(vm.runInContext(api + '\napi();', context),
    /licence from a previous release.*This request did not retire your server.*fresh setup link for the current release/);
});

test('Manage replacement submits the current server identity without requiring a new server UUID', async () => {
  const match = source.match(/\$\('replacement-request'\)\.addEventListener\('submit', ([\s\S]*?)\n\}\);/);
  assert.ok(match);
  const button = {}, requests = [], reads = [], focused = [], cleared = [];
  const nodes = { 'replacement-request': { reportValidity: () => true, querySelector: () => button }, 'replacement-retired': { checked: true },
    'trial-installer': { hidden: false }, 'trial-recommended-heading': { focus: () => focused.push('installer') } };
  const record = { replacementReady: true, installationId: null };
  const context = vm.createContext({ $: id => nodes[id], currentInstallationId: 'current-public-installation-fixture',
    api: async (path, input) => { requests.push({ path, input }); return { json: async () => record }; },
    loadedRecord: { conversionInstallationId: 'fixture-old-id' }, setupLinkRequest: 0, showSetupLink: value => cleared.push(Object.keys(value)),
    showInstaller: (value, options) => { assert.equal(value.conversionInstallationId, null); assert.equal(options.readLink, false); },
    showLicense: value => assert.equal(value.replacementReady, true), loadInstallerLink: async generate => reads.push(generate), status: () => {} });
  vm.runInContext('globalThis.submit = ' + match[1] + '\n};', context);
  await context.submit({ preventDefault() {} });
  assert.deepEqual(JSON.parse(JSON.stringify(requests)), [{ path: '/retire-installation', input: { installationId: 'current-public-installation-fixture', retired: true } }]);
  assert.deepEqual(reads, [false], 'retirement clears the old displayed setup link without silently generating a new one');
  assert.deepEqual(focused, ['installer']);
  assert.deepEqual(cleared, [[]]);
  assert.equal(nodes['replacement-retired'].checked, false);
  assert.equal(button.disabled, false);
});

test('a retired server is shown as ready for ordinary installation with the existing expiry', () => {
  const renderer = source.slice(source.indexOf('function showLicense('), source.indexOf('async function download('));
  const nodes = new Map();
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { hidden: false, textContent: '', querySelector() { return this; }, nextElementSibling: {} });
    return nodes.get(id);
  };
  const context = vm.createContext({ $: node, showInstaller() {}, currentInstallationId: undefined, Date,
    document: { querySelector: node } });
  vm.runInContext(renderer + '\nshowLicense({replacementReady:true, installationId:null, retiredInstallationId:"retired-public-id", expiresAt:"2099-01-01T00:00:00Z", kind:"trial"});', context);
  assert.equal(node('replacement-request').hidden, true);
  assert.equal(node('trial-recovery').hidden, false);
  assert.equal(node('current-installation-id').textContent, 'No current binding');
  assert.match(node('retired-installation-id').textContent, /retired-public-id/);
  assert.match(node('trial-dates').textContent, /License expiry for the replacement/);
  assert.match(node('trial-next').textContent, /Generate a private setup link/);
  assert.match(node('trial-activate').textContent, /existing licence/);
});

test('Manage replacement navigation keeps the requested recovery intent and strips unrelated parameters', () => {
  const id = 'a'.repeat(64), browser = new EventTarget(), paths = [];
  browser.location = { pathname: '/trial', search: '?request=' + id + '&action=replace&review=1', hash: '' };
  browser.history = { replaceState(_state, _title, path) { paths.push(path); } };
  const context = vm.createContext({ URLSearchParams, window: browser, location: browser.location, history: browser.history });
  vm.runInContext(startup + '\n globalThis.intent = replacementIntent;', context);
  assert.equal(context.intent, true);
  assert.deepEqual(paths, ['/trial?request=' + id + '&action=replace']);
});


test('a delayed setup link read cannot restore the retired binding’s link', async () => {
  const render = source.slice(source.indexOf('let setupLinkTimer'), source.indexOf("$('generate-installer-link').addEventListener"));
  let resolveRead;
  const nodes = new Map();
  const node = id => { if (!nodes.has(id)) nodes.set(id, {}); return nodes.get(id); };
  const context = vm.createContext({ $: node, requestId: 'fixture', portalApi: () => new Promise(resolve => { resolveRead = resolve; }),
    clearTimeout, setTimeout });
  const first = vm.runInContext(render + '\nloadInstallerLink(false);', context);
  vm.runInContext('setupLinkRequest++; showSetupLink({});', context);
  resolveRead({ link: 'https://manage.example.invalid/old-link' });
  await first;
  assert.equal(node('installer-setup-value').value, '');
  assert.equal(node('copy-installer-invitation').hidden, true);
});

test('retirement restores the manual activation form after conversion', () => {
  const renderer = source.slice(source.indexOf('function showLicense('), source.indexOf('async function download('));
  const nodes = new Map(), moved = [];
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, {
      hidden: false, querySelector() { return this; }, nextElementSibling: {},
      insertBefore: () => moved.push(id),
    });
    return nodes.get(id);
  };
  node('trial-installer').hidden = true;
  const context = vm.createContext({ $: node, currentInstallationId: null, document: { querySelector: node } });
  vm.runInContext(renderer + '\nshowLicense({ conversionInstallationId: "fixture-old-binding" });\n' +
    'showLicense({ replacementReady: true, expiresAt: "2099-01-01" });', context);
  assert.deepEqual(moved, ['trial-conversion', 'trial-prepare']);
  assert.equal(node('installation-id').value, '');
  assert.equal(node('installation-id').readOnly, false);
  assert.equal(node('trial-prepare').hidden, false);
  assert.match(node('trial-next').textContent, /Open Manual setup/);
});
