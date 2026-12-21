import { useEffect, useState } from 'react';
import { GitBranch, GitPullRequest, ExternalLink, RefreshCw } from 'lucide-react';
import { api, Dialog, Field, Info, Problem, Toggle } from './common';
export function Deliver({ run, close, followup }) {
  const [info, set] = useState(null),
    [error, problem] = useState('');
  const [branch, name] = useState(''),
    [base, target] = useState(''),
    [title, edit] = useState(run.brief.split('\n')[0].slice(0, 160));
  const [body, describe] = useState(''),
    [publish, setPublish] = useState(false),
    [confirmed, confirm] = useState(false);
  const [status, setStatus] = useState(),
    [busy, setBusy] = useState(false);
  const request = (action) =>
    api('delivery', {
      id: run.id,
      action,
      branch,
      base,
      title,
      body,
      patchId: info?.patchId,
      repository: info?.repository,
    });
  useEffect(() => {
    request('inspect')
      .then((d) => {
        set(d);
        name(d.suggested);
        target(d.base);
      })
      .catch((e) => problem(e.message));
  }, [run.id]);
  const receipt = info?.receipt;
  async function save() {
    const receipt = await request(publish ? 'pr' : 'branch');
    set({ ...info, receipt });
    confirm(false);
    setPublish(false);
  }
  async function refresh() {
    setBusy(true);
    problem('');
    try {
      setStatus(await request('checks'));
    } catch (e) {
      problem(e.message);
    } finally {
      setBusy(false);
    }
  }
  const failures =
    status?.checks.filter((c) =>
      ['FAILURE', 'ERROR', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED'].includes(c.status?.toUpperCase()),
    ) || [];
  const ready = !!info && (!receipt.commit || publish);
  return (
    <Dialog
      title="Deliver reviewed changes"
      close={close}
      onSave={ready ? save : null}
      disabled={!confirmed}
      saveLabel={publish ? 'Push & open draft PR' : 'Create local branch'}
    >
      <Problem message={error} />
      {info && (
        <>
          <Info>
            {info.source}
            <br />
            Base commit · {info.sourceRevision.slice(0, 12)}
            <br />
            Approved patch · {info.patchId.slice(0, 12)}
          </Info>
          {receipt.commit ? (
            <div className="row">
              <GitBranch />
              <div>
                <b>{receipt.branch}</b>
                <p>{receipt.commit}</p>
              </div>
            </div>
          ) : (
            <Field
              label="New branch"
              hint="Creates one local commit without changing the working tree, index or currently checked-out branch."
            >
              <input required value={branch} onChange={(e) => name(e.target.value)} />
            </Field>
          )}
          {publish && (
            <>
              <Info>
                External action: push {receipt.branch} to <b>github.com/{info.repository}</b> and create a draft
                pull request. Repository workflows may start. Nothing is merged. A successful push remains if PR
                creation fails.
              </Info>
              <Field label="Pull request base branch">
                <input required value={base} onChange={(e) => target(e.target.value)} />
              </Field>
            </>
          )}
          {ready && (
            <>
              <Field label={publish ? 'Pull request title' : 'Commit summary'}>
                <input required maxLength={190} value={title} onChange={(e) => edit(e.target.value)} />
              </Field>
              {publish && (
                <Field label="Pull request description">
                  <textarea rows={5} maxLength={8000} value={body} onChange={(e) => describe(e.target.value)} />
                </Field>
              )}
              <Toggle
                label={
                  publish
                    ? 'I reviewed this destination and want to publish these changes.'
                    : 'I reviewed the patch and want this local branch created.'
                }
                value={confirmed}
                set={confirm}
              />
            </>
          )}
          {receipt.commit &&
            !receipt.pr &&
            !publish &&
            (info.repository && info.ghAvailable ? (
              <button type="button" onClick={() => setPublish(true)}>
                <GitPullRequest />
                Prepare draft pull request
              </button>
            ) : (
              <small>
                Local branch ready. Draft PRs require a matching GitHub.com origin and a signed-in GitHub CLI.
              </small>
            ))}
          {receipt.pr && (
            <>
              <a href={receipt.pr} target="_blank" rel="noreferrer">
                Open pull request <ExternalLink />
              </a>
              <button type="button" disabled={busy} onClick={refresh}>
                <RefreshCw />
                Refresh CI and review
              </button>
              {status && (
                <>
                  <h4>
                    {status.state} · {status.review || 'No review decision'}
                  </h4>
                  {status.changed && (
                    <Info>PR head changed since delivery. These checks are for a newer commit.</Info>
                  )}
                  {status.checks.map((c, i) => (
                    <div className="row" key={i}>
                      <b>{c.name}</b>
                      <span className="spacer" />
                      <code>{c.status}</code>
                    </div>
                  ))}
                  {!!failures.length && (
                    <button
                      type="button"
                      onClick={() =>
                        followup(
                          'Investigate the failed checks on ' +
                            receipt.pr +
                            '\n' +
                            failures.map((c) => c.name + ': ' + c.status).join('\n'),
                          receipt.branch,
                        )
                      }
                    >
                      Draft a follow-up task
                    </button>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </Dialog>
  );
}
