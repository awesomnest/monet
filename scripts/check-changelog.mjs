import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const base = process.argv[2];
if (!base) throw new Error('Usage: node scripts/check-changelog.mjs <base-commit>');

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trimEnd();
}

const root = git('rev-parse', '--show-toplevel');
const read = (path) => readFileSync(join(root, path), 'utf8');
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const categories = new Set(['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security']);

function sections(markdown) {
  const result = [];
  let category;
  for (const line of markdown.split(/\r?\n/)) {
    const heading = /^## \[([^\]]+)\](?: - (\d{4}-\d{2}-\d{2}))?$/.exec(line);
    if (heading) {
      result.push({ version: heading[1], date: heading[2], entries: new Map() });
      category = undefined;
    } else if (line.startsWith('### ')) {
      category = line.slice(4).trim();
    } else if (line.startsWith('- ') && categories.has(category) && result.length) {
      const entry = line.slice(2).trim();
      const entries = result.at(-1).entries;
      if (!entries.has(category)) entries.set(category, []);
      if (entry) entries.get(category).push(entry);
    }
  }
  return result;
}

const version = JSON.parse(read('package.json')).version;
for (const path of ['apps/api/package.json', 'apps/web/package.json']) {
  if (!semver.test(version) || JSON.parse(read(path)).version !== version) {
    throw new Error(`Update ${path} and the root package.json to the same semantic version.`);
  }
}

const current = read('CHANGELOG.md');
const [unreleased, latest] = sections(current);
const unreleasedText = current.split(/^## /m)[1] ?? '';
const buildVersion = /^Builds from `main` use version `([^`]+)` with the full commit SHA as build metadata\.$/m
  .exec(unreleasedText)?.[1];
if (unreleased?.version !== 'Unreleased' || unreleased.date || buildVersion !== version) {
  throw new Error('Start CHANGELOG.md with an Unreleased section that records the current build version.');
}

// Initial push to a brand-new branch/repository has an all-zero base commit SHA.
if (/^0+$/.test(base)) {
  process.exit(0);
}

const previous = git('-C', root, 'ls-tree', '--name-only', base, '--', 'CHANGELOG.md')
  ? git('-C', root, 'show', `${base}:CHANGELOG.md`)
  : '';
const previousSections = sections(previous);

const newRelease = latest && !previousSections.some((section) => section.version === latest.version);
if (newRelease) {
  const date = latest.date && new Date(latest.date);
  if (latest.version !== version || !date || Number.isNaN(date.getTime()) ||
      date.toISOString().slice(0, 10) !== latest.date ||
      ![...latest.entries.values()].some((entries) => entries.length)) {
    throw new Error('Add a dated release section below Unreleased for the current version, with at least one entry.');
  }
}
const baseVersion = JSON.parse(git('-C', root, 'show', `${base}:package.json`)).version;
if (version !== baseVersion && !newRelease) {
  throw new Error('A version change requires a new dated release section in CHANGELOG.md.');
}

const dependabotEmail = '49699333+dependabot[bot]@users.noreply.github.com';
const dependabotAllowedFile =
  /^(?:(?:apps\/[^/]+\/)?package\.json|package-lock\.json|\.github\/workflows\/[^/]+\.ya?ml)$/;

function isDependabotDependencyOnly() {
  const nonMergeAuthors = git('-C', root, 'log', '--no-merges', '--format=%ae', `${base}..HEAD`)
    .split(/\r?\n/)
    .filter(Boolean);
  if (!nonMergeAuthors.length || !nonMergeAuthors.every((email) => email.toLowerCase() === dependabotEmail)) {
    return false;
  }
  const changedFiles = git('-C', root, 'diff', '--name-only', `${base}..HEAD`)
    .split(/\r?\n/)
    .filter(Boolean);
  return changedFiles.length > 0 && changedFiles.every((file) => dependabotAllowedFile.test(file));
}

const previousEntries = new Set(previousSections.flatMap((section) => [...section.entries.values()].flat()));
const addedEntry = [...unreleased.entries.values()].some(([first]) => first && !previousEntries.has(first));
if (!newRelease && !addedEntry && !isDependabotDependencyOnly()) {
  throw new Error('Prepend a new changelog entry in the appropriate Unreleased category.');
}
