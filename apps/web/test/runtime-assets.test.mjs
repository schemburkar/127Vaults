import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { PWA_FILES } from '../pwa-build.mjs';

test('offline shell contains the complete static module graph and both HTTP launchers serve it', () => {
  const files = new Map(PWA_FILES.map(([name, source]) => ['/' + name, source]));
  const server = readFileSync(new URL('../../server/src/main.mjs', import.meta.url), 'utf8');
  const vite = readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8');
  for (const [name, source] of files) {
    if (!/\.(?:mjs|js)$/.test(name)) continue;
    assert(server.includes(`'${name}'`), `server asset route missing: ${name}`);
    assert(vite.includes(`'${name}'`), `dev asset route missing: ${name}`);
    const text = readFileSync(new URL('../' + source, import.meta.url), 'utf8');
    const parsed = ts.createSourceFile(source, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    function inspect(node) {
      if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
        const imported = node.moduleSpecifier.text;
        assert(imported.startsWith('/') || imported.startsWith('.'), `bare runtime import: ${imported}`);
        const path = new URL(imported, 'https://fixture.invalid' + name).pathname;
        assert(files.has(path), `offline dependency missing: ${name} imports ${path}`);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(parsed);
  }
  const docker = readFileSync(new URL('../../server/Dockerfile', import.meta.url), 'utf8').split('FROM runtime-common AS runtime')[1];
  for (const name of ['pqc-device.mjs', 'pqc-trust.mjs', 'peer-trust.mjs']) assert(docker.includes(`COPY apps/web/src/${name} apps/web/src/${name}`));
});
