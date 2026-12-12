import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
export function assertMainSynchronized(revision, directory = process.cwd(), { tagVersion } = {}) {
  if (!/^[a-f0-9]{40}$/.test(revision ?? '')) throw Error('Expected the exact 40-character release source.');
  const git = args => execFileSync('git', args, { cwd: directory, encoding: 'utf8', windowsHide: true }).trim();
  if (git(['branch','--show-current']) !== 'main') throw Error('Release requires local main.');
  if (git(['status','--porcelain'])) throw Error('Commit intended release work; preserve unrelated edits before publishing.');
  const head = git(['rev-parse','HEAD']), remote = git(['rev-parse','refs/remotes/origin/main']);
  if (head !== remote || git(['rev-list','--count','origin/main..main']) !== '0') throw Error('Fetch and synchronize local main and origin/main before creating a release.');
  if (tagVersion === undefined && head !== revision) throw Error('The synchronized main checkout does not match the dispatched source.');
  if (tagVersion !== undefined) {
    if (!/^\d+\.\d+\.\d+$/.test(tagVersion)) throw Error('Expected a coordinated X.Y.Z release version.');
    try { git(['merge-base','--is-ancestor',revision,'origin/main']); }
    catch { throw Error('The package source is not reachable from origin/main.'); }
    const notes = `docs/release/${tagVersion}.md`;
    if (git(['rev-parse',`${revision}:${notes}`]) !== git(['rev-parse',`HEAD:${notes}`])) {
      throw Error('The GitHub release notes differ from the package source.');
    }
  }
  return { sourceRevision: revision, localMain: head, remoteMain: remote, unpushedCommits: 0 };
}
// CI has no local main to synchronize or push. Its separate checkout must
// remain pinned, and the dispatched commit must still be in pushed main.
export function assertActionsSource(revision,directory=process.cwd(),{requireTip=false}={}) {
  if (!/^[a-f0-9]{40}$/.test(revision ?? '')) throw Error('Expected the exact 40-character release source.');
  const git = args => execFileSync('git',args,{cwd:directory,encoding:'utf8',windowsHide:true}).trim();
  const head=git(['rev-parse','HEAD']);
  if (head!==revision||git(['branch','--show-current'])||git(['status','--porcelain']))
    throw Error('Expected a clean, detached runner checkout of the dispatched source.');
  const remoteMain=git(['rev-parse','refs/remotes/origin/main']);
  try { git(['merge-base','--is-ancestor',revision,remoteMain]); }
  catch { throw Error('The dispatched source is no longer reachable from origin/main.'); }
  if(requireTip&&head!==remoteMain)throw Error('Refusing to deploy stale site source; dispatch at the current origin/main.');
  return {sourceRevision:revision,remoteMain};
}
export async function checkReleaseNotes(version, directory = process.cwd()) {
  if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw Error('Expected a coordinated X.Y.Z release version.');
  const entries = JSON.parse(await readFile(resolve(directory,'public-website/release-notes.json'),'utf8'));
  const matching = entries.filter(entry => entry.version === version);
  if (matching.length !== 1 || !matching[0].changes?.length) throw Error('Prepare versioned public release notes first.');
  const markdown = await readFile(resolve(directory,`docs/release/${version}.md`),'utf8');
  const html = await readFile(resolve(directory,'public-website/downloads.html'),'utf8');
  if (!markdown.replaceAll('\r\n','\n').startsWith(`# 127Vaults ${version}\n`) || !html.includes(`id="version-${version.replaceAll('.','-')}"`)) throw Error('Build and commit matching Markdown and public site notes first.');
  return { version, notesFile: `docs/release/${version}.md` };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [action, value, version] = process.argv.slice(2);
    let result;
    if (action === 'sync' && version === undefined) result = assertMainSynchronized(value);
    else if (action === 'tag' && version !== undefined) result = assertMainSynchronized(value, process.cwd(), { tagVersion: version });
    else if (action === 'actions' && version === undefined) result = assertActionsSource(value);
    else if (action === 'actions-tip' && version === undefined) result = assertActionsSource(value,process.cwd(),{requireTip:true});
    else if (action === 'notes' && version === undefined) result = await checkReleaseNotes(value);
    else throw Error('Use workflow-gates.mjs sync REVISION | tag REVISION VERSION | actions REVISION | actions-tip REVISION | notes VERSION');
    console.log(JSON.stringify(result));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
