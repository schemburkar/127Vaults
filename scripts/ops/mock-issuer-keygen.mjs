// Creates a disposable test issuer key outside the repository.
import { generateIssuerMaterial } from './issuer-key.mjs';
import { writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const target = resolve(process.argv[2] ?? '');
if (!process.argv[2] || target === checkout || target.startsWith(checkout + sep)) throw Error('Choose a new private-key path outside the repository.');
if (process.argv.slice(3).some(value => value !== '--allow-classical-issuer')) throw Error('Unknown issuer key-generation option');
const allowClassical = process.argv.includes('--allow-classical-issuer');
const material = generateIssuerMaterial({ algorithm: allowClassical ? 'Ed25519' : 'ML-DSA-65', allowClassical });
await writeFile(target, material.privateKeyPem, { flag: 'wx', mode: 0o600 });
const publicKeysPath = `${target}.keys.json`;
const publicKeys = { mock: material.publicKeyPem };
await writeFile(publicKeysPath, JSON.stringify(publicKeys, null, 2) + '\n', { flag: 'wx', mode: 0o644 });
process.stdout.write(`Disposable ${material.algorithm} issuer key written to ${target}. Keep it private.\nPublic key catalogue: ${publicKeysPath}\n`);
