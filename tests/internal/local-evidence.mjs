import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Historical operator evidence is local data, not a source dependency in Git.
export function localEvidence(repository, file) {
  const source = join(repository, file);
  if (existsSync(source)) return source;
  return join(process.env.VAULTS_LOCAL_EVIDENCE_ROOT || join(homedir(), '.127vaults-local', 'evidence'), file);
}

// A clean checkout has no historical receipts. Create the output directory
// only when a fixture has evidence to write.
export async function writePqcContinuationReceipt(file, evidence, repository = fileURLToPath(new URL('../../', import.meta.url))) {
  const output = join(repository, '.tools', 'verification', 'pqc-continuation');
  await mkdir(output, { recursive: true });
  await writeFile(join(output, file), JSON.stringify(evidence, null, 2) + '\n');
}