import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertMainSynchronized, assertActionsSource, checkReleaseNotes } from './workflow-gates.mjs';
test('release source gate rejects dirty, unpushed, stale and non-main source', async t => {
  const directory = await mkdtemp(join(tmpdir(),'127v-release-sync-')); t.after(()=>rm(directory,{recursive:true,force:true}));
  const git = args => execFileSync('git',args,{cwd:directory,encoding:'utf8',windowsHide:true}).trim();
  git(['init','-b','main']); git(['config','user.name','Release gate test']); git(['config','user.email','release@example.invalid']);
  const tagGate = revision => assertMainSynchronized(revision, directory, { tagVersion: '1.2.3' });
  await mkdir(join(directory, 'docs/release'), { recursive: true });
  const notes = join(directory, 'docs/release/1.2.3.md');
  await writeFile(notes, '# 127Vaults 1.2.3\n');
  await writeFile(join(directory,'source'),'one'); git(['add','.']); git(['commit','-m','first']);
  const first = git(['rev-parse','HEAD']); git(['update-ref','refs/remotes/origin/main',first]);
  assert.equal(assertMainSynchronized(first,directory).unpushedCommits,0);
  await writeFile(join(directory,'source'),'two'); assert.throws(()=>assertMainSynchronized(first,directory),/Commit intended/);
  assert.throws(() => tagGate(first), /Commit intended/);
  git(['add','.']); git(['commit','-m','second']); const second=git(['rev-parse','HEAD']);
  assert.throws(()=>assertMainSynchronized(second,directory),/synchronize/);
  assert.throws(() => tagGate(first), /synchronize/);
  git(['update-ref','refs/remotes/origin/main',second]);
  assert.throws(()=>assertMainSynchronized(first,directory),/does not match the dispatched source/);
  assert.deepEqual(tagGate(first), { sourceRevision: first, localMain: second, remoteMain: second, unpushedCommits: 0 });
  git(['checkout','-b','unmerged']);
  git(['commit','--allow-empty','-m','unmerged source']);
  const unmerged = git(['rev-parse','HEAD']);
  git(['checkout','main']);
  assert.throws(() => tagGate(unmerged), /not reachable/);
  await writeFile(notes, 'Changed after packaging');
  git(['add','.']); git(['commit','-m','change release notes']);
  git(['update-ref','refs/remotes/origin/main',git(['rev-parse','HEAD'])]);
  assert.throws(() => tagGate(first), /notes differ/);
  git(['checkout','-b','other']); assert.throws(()=>assertMainSynchronized(second,directory),/local main/);
});
test('release notes gate requires one version and matching committed Markdown and rendered site notes', async t => {
  const directory = await mkdtemp(join(tmpdir(),'127v-release-notes-')); t.after(()=>rm(directory,{recursive:true,force:true}));
  await assert.rejects(checkReleaseNotes('bad',directory),/coordinated/);
  await mkdir(join(directory,'public-website')); await mkdir(join(directory,'docs/release'),{recursive:true});
  const notes=[{version:'1.2.3',changes:['Verified change']}];
  await writeFile(join(directory,'public-website/release-notes.json'),JSON.stringify(notes));
  await writeFile(join(directory,'docs/release/1.2.3.md'),'# 127Vaults 1.2.3\r\n\r\nRelease notes.');
  await writeFile(join(directory,'public-website/downloads.html'),'<h2 id="version-1-2-3">Version 1.2.3</h2>');
  assert.equal((await checkReleaseNotes('1.2.3',directory)).version,'1.2.3');
  await writeFile(join(directory,'public-website/downloads.html'),'<h2>Old version</h2>');
  await assert.rejects(checkReleaseNotes('1.2.3',directory),/matching Markdown/);
  await writeFile(join(directory,'public-website/release-notes.json'),JSON.stringify([...notes,...notes]));
  await assert.rejects(checkReleaseNotes('1.2.3',directory),/versioned public release notes/);
});

test('detached runner ignores unrelated local changes and permits a newer pushed main', async t => {
  const root=await mkdtemp(join(tmpdir(),'127v-actions-source-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const developer=join(root,'developer'), runner=join(root,'runner');
  await mkdir(developer); await mkdir(runner);
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
  const dev=(...args)=>git(developer,...args), ci=(...args)=>git(runner,...args);
  dev('init','-b','main'); dev('config','user.name','Release test'); dev('config','user.email','test@example.invalid');
  await writeFile(join(developer,'source'),'release');
  dev('add','.'); dev('commit','-m','dispatch source');
  const revision=dev('rev-parse','HEAD');
  dev('commit','--allow-empty','-m','newer main');
  const remoteMain=dev('rev-parse','HEAD');
  ci('clone','--no-hardlinks',developer,'.'); ci('switch','--detach',revision);
  dev('commit','--allow-empty','-m','local work after runner checkout');
  await writeFile(join(developer,'source'),'untouched draft');
  assert.deepEqual(assertActionsSource(revision,runner),{sourceRevision:revision,remoteMain});
  assert.throws(()=>assertActionsSource(revision,runner,{requireTip:true}),/stale site source/);
  assert.throws(()=>assertActionsSource(remoteMain,runner),/detached runner checkout/);
  await writeFile(join(runner,'source'),'unexpected modification');
  assert.throws(()=>assertActionsSource(revision,runner),/clean, detached/);
  ci('restore','source');
  ci('update-ref','refs/remotes/origin/main', ci('-c','user.name=Runner','-c','user.email=runner@example.invalid','commit-tree', revision+'^{tree}','-m','rewritten unrelated main'),remoteMain);
  assert.throws(()=>assertActionsSource(revision,runner),/no longer reachable/);
});

test('Windows Actions source stage works in a detached checkout with private state outside it', {skip:process.platform!=='win32'}, async t=>{
  const root=await mkdtemp(join(tmpdir(),'127v-actions-entry-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dev=join(root,'dev'), runner=join(root,'runner'), config=join(root,'private'), output=join(root,'output');
  for(const path of [dev,runner,config]) await mkdir(path);
  for(const path of ['scripts/release','docs/release','public-website'])await mkdir(join(dev,path),{recursive:true});
  for(const file of ['actions-paths.ps1','actions-stage.ps1','publish-workflow.ps1','workflow-gates.mjs'])
    await copyFile(new URL(file,import.meta.url),join(dev,'scripts/release',file));
  await writeFile(join(dev,'docs/release/1.2.3.md'),'# 127Vaults 1.2.3\n');
  await writeFile(join(dev,'public-website/release-notes.json'),JSON.stringify([{version:'1.2.3',changes:['test']}]));
  await writeFile(join(dev,'public-website/downloads.html'),'<h2 id="version-1-2-3">Release</h2>');
  await writeFile(join(config,'release-set.json'),JSON.stringify({cacheRoot:'../cache'}));
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']}).trim();
  git(dev,'init','-b','main'); git(dev,'config','user.name','Release test');git(dev,'config','user.email','ci@example.invalid');
  git(dev,'add','.');git(dev,'commit','-m','dispatch source');const revision=git(dev,'rev-parse','HEAD');
  git(runner,'clone','--no-hardlinks',dev,'.');git(runner,'switch','--detach',revision);
  git(dev,'commit','--allow-empty','-m','later main');
  await writeFile(join(dev,'local-draft'),'leave me alone');
  const env={...process.env,GITHUB_ACTIONS:'true',GITHUB_STEP_SUMMARY:'',RELEASE_RUN:'18',RELEASE_ATTEMPT:'1',RELEASE_SOURCE:revision,
    RELEASE_VERSION:'1.2.3',RELEASE_BUILD_ONLY:'true',VAULTS_RUNNER_CONFIG:config,VAULTS_RUNNER_OUTPUT:output};
  const run=(stage)=>execFileSync('pwsh',['-NoProfile','-File','./scripts/release/actions-stage.ps1','-Stage',stage],
    {cwd:runner,env,encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe']});
  assert.match(run('Source'),/Release workflow passed/);
  assert.throws(()=>run('RunnerSignIn'),/Build-only requests cannot call publish stages/);
  const result=join(output,'actions/actions-release-18');
  assert.equal(JSON.parse(await readFile(join(result,'attempt-1-Source.json'),'utf8')).sourceRevision,revision);
  assert.equal(JSON.parse(await readFile(join(result,'release-set.json'),'utf8')).deploymentConfig,join(config,'config.json'));
  assert.equal(await readFile(join(dev,'local-draft'),'utf8'),'leave me alone');
  assert.equal(git(runner,'status','--porcelain'),'');
});

test('isolated release jobs prepare their dependencies before checks and publish only verifies live output', async () => {
  const yaml = await readFile(new URL('../../.github/workflows/release-publish.yml', import.meta.url), 'utf8');
  function steps(job) {
    const start = yaml.split(/\r?\n/).findIndex(line => line === '  ' + job + ':');
    assert.ok(start >= 0, 'Release job missing: ' + job);
    const lines = yaml.split(/\r?\n/).slice(start + 1);
    const end = lines.findIndex(line => /^  [\w-]+:/.test(line));
    return (end < 0 ? lines : lines.slice(0, end)).map(line => line.trim());
  }
  function inOrder(lines, ...commands) {
    let previous = -1;
    for (const command of commands) {
      const index = lines.indexOf('run: ' + command);
      assert.ok(index > previous, 'Missing or out-of-order release command: ' + command);
      previous = index;
    }
  }
  const stage = name => './scripts/release/actions-stage.ps1 -Stage ' + name;
  const install = 'pnpm install --frozen-lockfile';
  const wasm = 'node scripts/build-fixture.mjs --provision';
  inOrder(steps('package'), install, stage('Preflight'), stage('WorkspaceCheck'), stage('WorkspaceTest'), stage('PackageInstaller'));
  for (const [job, runner, platform] of [['mac-x64', 'macos-15-intel', 'macos-x64'], ['mac-arm64', 'macos-15', 'macos-arm64']]) {
    const mac = steps(job);
    assert.ok(mac.includes('needs: authorize-build'));
    assert.ok(mac.includes('runs-on: ' + runner));
    assert.ok(mac.some(line => line.startsWith('run: node scripts/release/experimental-mac.mjs verify ') && line.endsWith(platform)));
    assert.ok(mac.some(line => line.includes('name='+job+'-handoff-')));
    assert.ok(steps('seal').some(line => line.includes('-Platform '+platform+' -EncryptedBundle')));
  }
  assert.ok(steps('package').includes('needs: authorize-build'));
  assert.ok(steps('seal').includes('needs: [package, mac-x64, mac-arm64]'));
  inOrder(steps('seal'), install, wasm, stage('PackageSeal'));
  assert.ok(!steps('seal').includes('run: ' + stage('Source')), 'Source receipt is created once per attempt');
  assert.ok(steps('acceptance').includes('needs: seal'));
  inOrder(steps('acceptance'), install, wasm, stage('Accept'), stage('RunnerSignIn'));
  const publish = steps('publish');
  inOrder(publish, install, stage('RunnerSignInBeforeDeploy'), stage('CodeQL'), wasm, stage('Deploy'),
    stage('Live'), stage('Notes'), stage('GitHub'), stage('VerifyGitHub'), stage('Finalize'));
  assert.deepEqual(publish.filter(line => line.startsWith('run: ')), [install, stage('RunnerSignInBeforeDeploy'),
    stage('CodeQL'), wasm, stage('Deploy'), stage('Live'), stage('Notes'), stage('GitHub'), stage('VerifyGitHub'),
    stage('Finalize')].map(command => 'run: ' + command));
});
