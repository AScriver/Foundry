import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  BookMarked,
  FilePlus2,
  FlaskConical,
  GitCompareArrows,
  Pencil,
  Plus,
  RefreshCw,
  Send,
} from 'lucide-react';
import { benchmarkPair, caseFromRun, caseLimit, validateCases } from '../shared/benchmarks.mjs';
import { api, Dialog, Field, IconButton, Info, Problem, stamp, Toggle, uid } from './common';
import { Preflight } from './preflight';
import './benchmarks.css';

function CaseEditor({ item, factory, existing, prior, submit, remove, close }) {
  const [draft, set] = useState(item);
  const bind = (name) => ({ value: draft[name], onChange: (e) => set({ ...draft, [name]: e.target.value }) });
  const defaults = factory.layers[0].nodes[0];
  return (
    <Dialog
      wide
      title={existing ? 'Edit test case' : prior ? 'Save run as a test case' : 'New test case'}
      subtitle="Save a fixed task and acceptance criteria for repeatable comparisons."
      onSave={() => submit({ ...draft, name: draft.name.trim() })}
      onDelete={existing ? () => remove(draft.id) : undefined}
      deleteLabel="Remove case"
      close={close}
      saveLabel={existing ? 'Save changes' : 'Save case'}
    >
      {prior && (
        <Info>
          Only the brief and acceptance criteria are copied. Run results, decisions and source files stay out of
          the case.
        </Info>
      )}
      {!existing && !draft.brief && !draft.criteria && defaults.brief && (
        <button
          type="button"
          className="case-import"
          onClick={() => set({ ...caseFromRun(defaults, draft.id), name: draft.name })}
        >
          <FilePlus2 /> Use the factory’s current task
        </button>
      )}
      <Field label="Case name">
        <input
          autoFocus
          required
          maxLength={80}
          placeholder="Shipping threshold and express orders"
          {...bind('name')}
        />
      </Field>
      <Field label="Task brief">
        <textarea required rows={4} maxLength={12000} {...bind('brief')} />
      </Field>
      <Field label="Acceptance criteria">
        <textarea required rows={5} maxLength={8000} {...bind('criteria')} />
      </Field>
      <small>
        Available across this workspace. Avoid secrets. Saving does not start a run or change the factory’s default
        task.
      </small>
    </Dialog>
  );
}

function Comparison({ item, factory, close, enqueuePair }) {
  const [versions, setVersions] = useState(null),
    [chosen, setChosen] = useState([]);
  const [mode, setMode] = useState('live'),
    [confirmed, confirm] = useState(false);
  const [pair, setPair] = useState(null),
    [reports, setReports] = useState({}),
    [error, problem] = useState(''),
    [reload, refresh] = useState(0);
  useEffect(() => {
    let ignore = false;
    Promise.all([api('versions'), api('queue')])
      .then(([list, queue]) => {
        if (ignore) return;
        if (queue.running) throw new Error('Pause the work queue before preparing a pair, then refresh.');
        const available = list.filter((version) => version.factories.some((f) => f.id === factory.id));
        setVersions(available);
        if (available.length >= 2) setChosen([available[1].revision, available[0].revision]);
      })
      .catch((e) => {
        if (!ignore) problem(e.message);
      });
    return () => {
      ignore = true;
    };
  }, [factory.id, reload]);

  useEffect(() => {
    if (chosen.length !== 2) return;
    let ignore = false;
    Promise.all(chosen.map((v) => api('versions/' + v)))
      .then((items) => {
        if (ignore) return;
        setPair(
          benchmarkPair(
            item,
            factory.id,
            items.map((i) => i.config),
            mode,
          ),
        );
      })
      .catch((e) => {
        if (!ignore) problem(e.message);
      });
    return () => {
      ignore = true;
    };
  }, [chosen, mode, item, factory.id]);

  function reset() {
    confirm(false);
    setReports({});
    setPair(null);
    problem('');
  }
  function change(index, revision) {
    reset();
    setChosen(chosen.map((v, i) => (i === index ? revision : v)));
  }
  const needsChecks = pair?.sides.some((side) => side.needsBaseline);
  const mismatch = reports[0]?.revision && reports[1]?.revision && reports[0].revision !== reports[1].revision;
  const ready = pair && !mismatch && pair.sides.every((side, index) => {
    const report = reports[index];
    return !side.needsBaseline ||
      (report?.ok && report.revision && report.baselineId && report.baseline?.status === 'passed');
  });
  return (
    <Dialog
      wide
      title="Compare two versions"
      subtitle={factory.name + ' · ' + item.name}
      close={close}
      disabled={!ready || !confirmed}
      saveLabel="Queue both tasks"
      onSave={async () => {
        if (!ready || !confirmed) return;
        const payload = { ...pair.payload };
        if (needsChecks) payload.baselineIds = pair.sides.map((_, index) => reports[index]?.baselineId || null);
        confirm(false);
        await enqueuePair(payload);
      }}
    >
      <details className="case-copy">
        <summary>Review the shared task</summary>
        <p>{item.brief}</p>
        <b>Acceptance criteria</b>
        <p>{item.criteria}</p>
      </details>
      <Problem message={error} />
      {error && (
        <button
          type="button"
          onClick={() => {
            reset();
            setVersions(null);
            setChosen([]);
            refresh(reload + 1);
          }}
        >
          <RefreshCw /> Refresh versions and queue
        </button>
      )}
      {!error && !versions && <p>Reading workspace versions…</p>}
      {versions?.length < 2 && (
        <Info>
          Save a second version of this factory first. Try changing one node or lesson and keep the source project
          fixed.
        </Info>
      )}
      {versions?.length >= 2 && (
        <>
          <div className="case-sides">
            {chosen.map((v, index) => {
              const side = pair?.sides[index];
              return (
                <div key={index} className="case-side">
                  <Field label={index ? 'B  ·  Candidate' : 'A  ·  Baseline'}>
                    <select value={v} onChange={(e) => change(index, Number(e.target.value))}>
                      {versions.map(({ revision, label, time }) => (
                        <option key={revision} value={revision} disabled={revision === chosen[1 - index]}>
                          v{revision} · {label || stamp(time)}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {side && (
                    <>
                      <b>{side.factory.name}</b>
                      <small>
                        {side.nodes} nodes · {side.roles.length} roles · {side.factory.lessons?.length || 0}{' '}
                        {side.factory.lessons?.length === 1 ? 'lesson' : 'lessons'}
                      </small>
                      <small>
                        {side.factory.source ? 'Ref: ' + (side.factory.ref || 'HEAD') : 'Bundled example'}
                      </small>
                      {!!side.commands.length && (
                        <details>
                          <summary>Project commands ({side.commands.length})</summary>
                          {side.commands.map((args, i) => (
                            <pre key={i}>{JSON.stringify(args)}</pre>
                          ))}
                        </details>
                      )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div className="case-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                reset();
                setChosen([...chosen].reverse());
              }}
            >
              <GitCompareArrows /> Swap A/B
            </button>
            <select
              aria-label="Comparison mode"
              value={mode}
              onChange={(e) => {
                reset();
                setMode(e.target.value);
              }}
            >
              <option value="live">Live comparison</option>
              <option value="preview">Preview both</option>
            </select>
          </div>
          {pair?.identical && (
            <p className="amber">
              Both versions have identical factory and agent settings. This tests repeatability, not a workflow
              change.
            </p>
          )}
          {!pair && !error && <small>Checking both snapshots…</small>}
          {pair && (
            <>
              {mode === 'live' ? (
                <Info>
                  Both tasks pin the same source revision:{' '}
                  <b>{pair.sides[0].factory.source || 'Bundled example'}</b>. Analytics matches live runs only when
                  the project, source revision, brief and acceptance criteria are identical.
                </Info>
              ) : (
                <Info>
                  Previews simulate the workflow without using Codex or reading the project. They do not count
                  toward live comparisons.
                </Info>
              )}
              {pair.sides.map((side, index) => side.needsBaseline && (
                <section key={chosen[index]} aria-label={'Verify v' + chosen[index]}>
                  <strong>{index ? 'B' : 'A'} · v{chosen[index]} · Required baseline</strong>
                  <Preflight
                    factory={side.factory}
                    onResult={(report) => {
                      confirm(false);
                      setReports((current) => ({ ...current, [index]: report }));
                    }}
                  />
                </section>
              ))}
              {mismatch && <Problem message="The versions resolve to different commits. Scan matching refs." />}
              {ready && (
                <Toggle
                  value={confirmed}
                  set={confirm}
                  label={'Add two ' + (mode === 'live' ? 'live tasks' : 'previews') + ' to the paused queue'}
                  hint={
                    mode === 'live'
                      ? 'Nothing runs on enqueue. Starting the queue later can use Codex and execute project checks twice.'
                      : 'Nothing starts until you run the queue.'
                  }
                />
              )}
            </>
          )}
        </>
      )}
    </Dialog>
  );
}

export function Cases({ config, factory, save, close, prior, enqueuePair, useCase }) {
  const cases = config.cases || [];
  const [draft, edit] = useState(() => (prior ? caseFromRun(prior, uid()) : null));
  const [comparison, compare] = useState(null),
    [filter, find] = useState('');
  const visible = cases.filter((item) =>
    [item.name, item.brief, item.criteria].join(' ').toLowerCase().includes(filter.toLowerCase().trim()),
  );
  function persist(next) {
    validateCases(next);
    return save({ ...config, cases: next });
  }
  if (draft) {
    const existing = cases.some((item) => item.id === draft.id);
    return (
      <CaseEditor
        item={draft}
        factory={factory}
        existing={existing}
        prior={prior}
        close={prior ? close : () => edit(null)}
        remove={(id) => persist(cases.filter((item) => item.id !== id))}
        submit={(next) =>
          persist(existing ? cases.map((item) => (item.id === next.id ? next : item)) : [...cases, next])
        }
      />
    );
  }
  if (comparison)
    return (
      <Comparison key={factory.id} item={comparison} factory={factory} close={() => compare(null)} enqueuePair={enqueuePair} />
    );
  return (
    <Dialog
      wide
      title="Test cases"
      subtitle={'Reuse a task or compare two versions of ' + factory.name + '.'}
      close={close}
    >
      <div className="case-actions">
        <input
          type="search"
          aria-label="Find a test case"
          placeholder="Search saved cases…"
          value={filter}
          onChange={(e) => find(e.target.value)}
        />
        <button
          type="button"
          className="primary"
          disabled={cases.length >= caseLimit}
          onClick={() => edit(caseFromRun(null, uid()))}
        >
          <Plus /> New case
        </button>
      </div>
      {!cases.length ? (
        <div className="case-empty">
          <FlaskConical size={30} />
          <h3>Keep the task fixed</h3>
          <p>
            Save a representative brief and its acceptance criteria here, or choose “Save as case” on a previous
            run. Compare changes to the workflow without changing the task.
          </p>
        </div>
      ) : !visible.length ? (
        <p>No matching cases.</p>
      ) : (
        visible.map((item) => (
          <article className="case-entry" key={item.id}>
            <div className="case-actions">
              <BookMarked size={17} />
              <b>{item.name}</b>
              <IconButton icon={Pencil} label={'Edit ' + item.name} onClick={() => edit(item)} />
            </div>
            <p>{item.brief}</p>
            <details>
              <summary>Acceptance criteria</summary>
              <p>{item.criteria}</p>
            </details>
            <div className="case-actions">
              <button type="button" onClick={() => useCase({ brief: item.brief, criteria: item.criteria })}>
                <Send /> Use task
              </button>
              <button type="button" onClick={() => compare(item)}>
                <GitCompareArrows /> Compare versions
              </button>
            </div>
          </article>
        ))
      )}
      <small>
        {cases.length} of {caseLimit} workspace cases · Comparisons use two saved versions, not unsaved edits.
      </small>
    </Dialog>
  );
}
