import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../loader.js';
import { changedPaths } from '../gate/git.js';
import { decideMerge } from '../gate/mergeGate.js';
const here = path.dirname(fileURLToPath(import.meta.url));
const { rules } = loadConfig(path.resolve(here, '../../../../config'), (d) => readdirSync(d));
const wt = process.argv[2]!;
const paths = changedPaths(wt, 'main');
console.log('changed:', paths);
for (const [qa, review] of [['unknown', 'pending'], ['pass', 'pending'], ['pass', 'approved']] as const)
  console.log(qa, review, '=>', JSON.stringify(decideMerge({ rules, changedPaths: paths, labels: ['feature'], qa, crossReview: review })));
