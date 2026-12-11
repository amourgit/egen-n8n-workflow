#!/usr/bin/env node
// Fails when the build of deploy/egen/Dockerfile would miss a file: the COPY sources of the edge stage and the
// files the n8n stage takes from the build stage must reach the context (deploy/egen/Dockerfile.dockerignore).
// Docker's rule: the last matching line wins, and a pattern matching a parent directory matches what is inside it.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SPECIAL = '\\^$.+()[]{}|';

function toRegExp(pattern) {
  const trimmed = pattern.replace(/^\/+|\/+$/g, '');
  let body = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const char = trimmed[i];
    if (trimmed.startsWith('**/', i)) {
      body += '(?:.*/)?';
      i += 2;
    } else if (trimmed.startsWith('**', i)) {
      body += '.*';
      i += 1;
    } else if (char === '*') body += '[^/]*';
    else if (char === '?') body += '[^/]';
    else body += SPECIAL.includes(char) ? `\\${char}` : char;
  }
  return new RegExp(`^${body}$`);
}

function isIgnored(file, rules) {
  const parents = file.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/'));
  let ignored = false;
  for (const rule of rules) {
    const negated = rule.startsWith('!');
    const regexp = toRegExp(negated ? rule.slice(1) : rule);
    if (parents.some((candidate) => regexp.test(candidate))) ignored = !negated;
  }
  return ignored;
}

const rules = readFileSync(path.join(root, 'deploy/egen/Dockerfile.dockerignore'), 'utf8')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line !== '' && !line.startsWith('#'));

const dockerfile = readFileSync(path.join(root, 'deploy/egen/Dockerfile'), 'utf8');
const sources = dockerfile
  .split('\n')
  .filter((line) => /^COPY\s/.test(line) && !line.includes('--from='))
  .map((line) => line.split(/\s+/).filter((word) => !word.startsWith('--')))
  .flatMap((words) => words.slice(1, -1))
  .filter((source) => source !== '.');
// The n8n stage reads these from the build stage's copy of the repository.
sources.push('docker/images/n8n/docker-entrypoint.sh', 'scripts/build-n8n.mjs', 'pnpm-lock.yaml', 'package.json');

const failures = [];
for (const source of sources) {
  if (!existsSync(path.join(root, source))) failures.push(`${source}: does not exist`);
  else if (isIgnored(source, rules)) failures.push(`${source}: excluded by Dockerfile.dockerignore`);
}
for (const secret of ['.env', 'deploy/egen/.env', 'packages/cli/.env', 'packages/x/node_modules/y']) {
  if (!isIgnored(secret, rules)) failures.push(`${secret}: must be excluded but is not`);
}
if (isIgnored('deploy/egen/.env.example', rules)) failures.push('deploy/egen/.env.example: must stay in the context');

if (failures.length > 0) {
  console.error(failures.join('\n'));
  process.exit(1);
}
console.log(`dockerignore ok (${sources.length} sources reach the build context)`);
