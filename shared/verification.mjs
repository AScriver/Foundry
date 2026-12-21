import { runtimePlan, validateRuntime } from './runtime-checks.mjs';
import { checkProjectPath } from './scope.mjs';

function target(value, kind) {
  checkProjectPath(value);
  const valid = value.length <= 500 && value === value.trim() && value.isWellFormed() &&
    !/(?:^|\/)[-@]|[;\x7f-\x9f]/.test(value);
  if (!valid || (kind === 'node' ? !/(?:^|\/)package\.json$/.test(value) : !/\.(?:cs|fs|vb)proj$/i.test(value)))
    throw Error(kind === 'node'
      ? 'Choose a repository-relative package.json path.'
      : 'Choose a repository-relative .csproj, .fsproj or .vbproj path.');
}

export function validateVerification(profile) {
  if (!profile || !['node', 'dotnet'].includes(profile.kind) ||
    typeof profile.restore !== 'boolean' || typeof profile.build !== 'boolean' ||
    Object.keys(profile).some(key => !['kind', 'project', 'tests', 'restore', 'build', 'runtime'].includes(key)))
    throw Error('Select a verification profile and explicit restore and build options.');
  target(profile.project, profile.kind);
  if (profile.kind === 'dotnet') {
    target(profile.tests, 'dotnet');
    if (!profile.restore) throw Error('.NET tests require restore in a fresh checkout.');
  } else if (profile.tests) throw Error('Node verification uses test discovery under the selected package.');
  validateRuntime(profile.runtime, profile.kind);
  return profile;
}

// Keep the consent preview and host execution on the same literal argument lists.
export function verificationSteps(profile) {
  const { kind, project, tests, restore, build } = validateVerification(profile);
  const steps = [];
  if (kind === 'node') {
    if (restore) steps.push(['npm', 'ci', '--ignore-scripts', '--no-fund', '--no-audit']);
    if (build) steps.push(['npm', 'run', 'build', '--ignore-scripts']);
    steps.push(['node', '--test']);
  } else {
    for (const file of new Set([project, tests]))
      steps.push(['dotnet', 'restore', './' + file, '--disable-build-servers']);
    if (build) steps.push(['dotnet', 'build', './' + project, '--no-restore', '--disable-build-servers']);
    steps.push(['dotnet', 'test', './' + tests, '--no-restore', '--disable-build-servers', '--logger', 'trx']);
  }
  return steps;
}

export function verificationPlan(profile) {
  const steps = verificationSteps(profile).map(parts =>
    parts.map(part => /\s/.test(part) ? JSON.stringify(part) : part).join(' '));
  if (profile.kind === 'node') steps.unshift('Working directory: ' + (profile.project.slice(0, -'package.json'.length) || './'));
  return [...steps, ...runtimePlan(profile.runtime)];
}
