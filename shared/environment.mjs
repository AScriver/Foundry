// A run never borrows a designer scan or a baseline embedded in a static report.
export function environmentEvidence(run, scan) {
  if (run?.mode === 'preview') return { status: 'Simulated', baseline: 'Simulated' };
  const candidate = run ? run.preflight : scan;
  const matched = typeof candidate?.revision === 'string' && candidate.revision.trim() &&
    (!run || (run.mode === 'live' && candidate.revision === run.sourceRevision));
  if (!matched) return { status: run ? 'Unknown' : scan ? 'Scan failed' : 'Not scanned', baseline: 'Unknown' };

  const { errors, warnings, ok } = candidate;
  let status = 'Unknown';
  if (errors?.length || ok === false) status = 'Blocked';
  else if (warnings?.length) status = 'Warnings';
  else if (ok === true && Array.isArray(errors) && Array.isArray(warnings)) status = 'No static findings';
  const baseline = (run || candidate).baseline?.status || 'Unknown';
  return { report: candidate, status, baseline: baseline === 'not-run' ? 'Not run' : baseline };
}
