import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function reviewCodeql(revision, analyses, alerts) {
  for (const language of ['actions', 'c-cpp', 'javascript-typescript', 'rust']) {
    if (!analyses.some(row => row.commit_sha === revision && row.category === `/language:${language}`
      && row.tool?.name === 'CodeQL' && !row.error)) {
      throw Error(`Successful CodeQL analysis for ${language} is required at the exact release source.`);
    }
  }
  if (alerts.length) throw Error('Resolve or review open CodeQL findings before publication.');
  return { sourceRevision: revision, status: 'passed', languages: ['actions', 'c-cpp', 'javascript-typescript', 'rust'], openFindings: 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [revision, receipt] = process.argv.slice(2);
  const repository = process.env.GITHUB_REPOSITORY;
  if (!/^[a-f0-9]{40}$/.test(revision ?? '') || !/^[\w.-]+\/[\w.-]+$/.test(repository ?? '')
    || !process.env.GITHUB_TOKEN || !receipt) throw Error('CodeQL gate requires release source, receipt path and GitHub workflow credentials.');
  async function pages(endpoint) {
    const rows = [];
    for (let page = 1; page <= 100; page++) {
      const response = await fetch(`https://api.github.com/repos/${repository}/code-scanning/${endpoint}&per_page=100&page=${page}`, {
        signal: AbortSignal.timeout(30000), redirect: 'error', headers: {
          Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
        },
      });
      if (!response.ok) throw Error(`CodeQL verification failed with HTTP ${response.status}.`);
      const batch = await response.json();
      if (!Array.isArray(batch)) throw Error('Invalid CodeQL API response.');
      rows.push(...batch);
      if (batch.length < 100) return rows;
    }
    throw Error('CodeQL verification exceeded its pagination limit.');
  }
  const analyses = await pages('analyses?ref=refs%2Fheads%2Fmain');
  const alerts = await pages('alerts?state=open&ref=refs%2Fheads%2Fmain');
  const result = reviewCodeql(revision, analyses, alerts);
  await writeFile(receipt, JSON.stringify({ ...result, checkedAt: new Date().toISOString() }, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify(result));
}
