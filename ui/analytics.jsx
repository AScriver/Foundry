import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  BarChart3,
  BookMarked,
  CheckCircle2,
  ChevronRight,
  Clock3,
  Coins,
  FastForward,
  FlaskConical,
  GitCompareArrows,
  Lightbulb,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { analyzeRuns, compareVariants, variantId, compareQuality } from '../shared/metrics.mjs';
import { api, duration, IconButton, Problem, stamp, Status, time } from './common';
import './analytics.css';
import { Improvements } from './improvements';

const number = (n) => (Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 1 }) : '—');
const percent = (n) => (Number.isFinite(n) ? number(100 * n) + '%' : '—');
const elapsed = (ms) => (ms > 0 && ms < 1000 ? number(Math.round(ms)) + ' ms' : duration(ms));
const label = (run) => run.name + ' · r' + run.revision;
const count = (value, word) => number(value) + ' ' + word + (value === 1 ? '' : 's');

function Metric({ icon: Icon, title, value, children }) {
  return (
    <div className="an-metric">
      <span>
        <Icon size={15} />
        {title}
      </span>
      <strong>{value}</strong>
      <small>{children}</small>
    </div>
  );
}

function Summary({ data, live }) {
  const total = data.runs.length;
  return (
    <section className="an-card an-statistics" aria-label="Run summary">
      <Metric icon={CheckCircle2} title="Completion" value={percent(data.successes / total)}>
        {number(data.successes)} of {count(total, 'run')} completed
      </Metric>
      <Metric icon={FastForward} title="First pass" value={percent(data.firstPass / total)}>
        {number(data.firstPass)} without rework or retry
      </Metric>
      <Metric icon={Clock3} title="Median duration" value={elapsed(data.elapsedMs)}>
        Work {elapsed(data.workMs)} · Wait {elapsed(data.waitMs)}
      </Metric>
      <Metric icon={ShieldCheck} title="Operator decisions" value={number(data.decisions)}>
        {number(data.changesRequested)} rejected or sent back
      </Metric>
      {live && (
        <Metric icon={Coins} title="Reported tokens" value={number(data.tokens)}>
          {data.incomplete > 0 && data.tokens !== null && 'Partial total · '}
          {data.cached == null ? 'Cached input unknown' : number(data.cached) + ' cached input' + (data.cachePartial ? ' (partial)' : '')}
        </Metric>
      )}
    </section>
  );
}

function RunTrend({ data, select, live }) {
  const [metric, choose] = useState('duration');
  const byTokens = live && metric === 'tokens';
  const recent = data.runs.slice(0, 8).reverse();
  const read = (r) => (byTokens ? r.tokens : r.elapsedMs);
  const max = Math.max(1, ...recent.map(read));
  const width = (n) => ({ width: (100 * n) / max + '%' });
  const format = byTokens ? number : elapsed;
  return (
    <section className="an-card an-panel">
      <div className="an-line">
        <h3>Recent runs</h3>
        {live && (
          <div className="an-switch">
            {['duration', 'tokens'].map((key) => (
              <button key={key} aria-pressed={metric === key} onClick={() => choose(key)}>
                {key === 'duration' ? 'Duration' : 'Tokens'}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="an-key">
        <span>{byTokens ? 'Uncached input + output' : 'Work'}</span>
        <span>{byTokens ? 'Cached input' : 'Operator wait'}</span>
        {recent.some((r) => byTokens ? r.cached == null || r.cachePartial || r.partial : r.waitMs === null) && <span>Unsplit</span>}
      </div>
      <div className="an-trend">
        {recent.map((run) => {
          const value = read(run);
          const secondary = byTokens
            ? run.cached == null || run.cachePartial || run.partial ? null : Math.min(run.cached, value)
            : run.waitMs;
          const display = byTokens && value == null ? 'Unknown' : format(value) + (byTokens && run.partial ? ' (partial)' : '');
          const caption =
            label(run) +
            ' · ' +
            stamp(run.started) +
            ' · ' +
            run.status +
            ' · ' +
            display +
            (byTokens ? '' : ' · Work ' + elapsed(run.workMs) + ' · Wait ' + elapsed(run.waitMs));
          return (
            <button
              key={run.id}
              title={caption}
              aria-label={caption + '. Open run.'}
              onClick={() => select(run.id)}
            >
              <span>
                <Status status={run.status} short />
                {time(run.finished)} · r{run.revision}
              </span>
              <span className="an-track">
                {value !== null && (
                  <>
                    <i className={secondary === null ? 'an-unknown' : ''} style={width(value - secondary)} />
                    <i style={width(secondary)} />
                  </>
                )}
              </span>
              <code>{display}</code>
            </button>
          );
        })}
      </div>
      <small>Finish time · Oldest to newest · Select a bar to inspect the run.</small>
      <div className="an-foot">
        <span>
          <Wrench size={15} /> {count(data.repairs, 'repair')}
        </span>
        <span>
          <RotateCcw size={15} /> {number(data.retries)} {data.retries === 1 ? 'retry' : 'retries'}
        </span>
        <span>{data.runs.filter((r) => r.status === 'failed').length} failed</span>
        <span>{data.runs.filter((r) => r.status === 'rejected').length} rejected</span>
      </div>
    </section>
  );
}

// All recommendations are rules over measured outcomes. The proposed text is
// curated, not copied from worker output or untrusted repository contents.
const focusedLessons = {
  environment: [
    'A setup error blocked verification. Check the selected tools and run a baseline before retrying.',
    'Report missing tools, dependencies or permissions as setup blockers. Do not adjust application logic or weaken a test to hide an environment failure.',
  ],
  existing: [
    'The exact failure was also recorded on the baseline. Check whether fixing it belongs in this brief.',
    'Distinguish pre-existing failures from new failures. If a failing baseline is outside the task, explain the limitation and leave the check intact.',
  ],
  regression: [
    'This check passed on the baseline. Review the changed files against the newly failing case.',
    'Rerun the previously passing check against the changed files. Verify the exact regression and neighboring boundary cases before requesting approval.',
  ],
  budget: [
    'The last failure hit the token budget. Review context size and the number of agent calls.',
    'Prioritize acceptance checks and the files they cover. Pass compact findings with file references instead of repeating long inputs or logs. Preserve unresolved blockers in the summary.',
  ],
  timeout: [
    'The most recent failure was a timeout. Check for repeated work before adjusting limits.',
    'Start with the smallest check that can settle the current question. If progress stalls, report the blocking operation with its evidence instead of repeating it.',
  ],
  verdict: [
    'The failed review had no explicit verdict. Reinforce the required output format.',
    'For review steps that require a verdict, end with exactly PASS or REVISE on a separate line. Use REVISE when acceptance evidence is missing and list the blockers above the verdict.',
  ],
  review: [
    'The failed review requested changes. Compare the implementation to the requirements.',
    'Before review, verify each acceptance criterion against the changed files, including failure paths and boundary values. Include the evidence and flag untested assumptions.',
  ],
  empty: [
    'The failed patch check found no changes. Verify the writer produced a diff before handoff.',
    'In implementation steps, verify that edits actually reached the working copy. Check the diff against the requested behavior. Distinguish proposed changes from applied ones and report blocked writes explicitly.',
  ],
};
function suggestions(data) {
  const items = [];
  const failed = data.nodes.find((node) => node.failed > 0);
  if (failed) {
    const check = ['check', 'scenario'].includes(failed.type) || failed.review;
    const [next, draft] = focusedLessons[failed.failureReason] || [];
    items.push({
      id: failed.failureRun,
      factoryId: failed.factoryId,
      title: 'Inspect ' + failed.name,
      evidence:
        number(failed.failed) +
        ' of ' +
        count(failed.attempts, 'attempt') +
        ' failed. ' +
        (next ||
          (check
            ? 'Identify the first unmet check before changing the workflow.'
            : 'Check the recorded error before retrying.')),
      draft:
        draft ||
        (check
          ? 'Before handoff, connect each acceptance criterion to a concrete check. Record the first failing case, and after any repair rerun that case and the full relevant suite. Mark unverified criteria explicitly.'
          : 'Verify prerequisites early. If an operation fails, identify the blocked step and the smallest reproducible failure. Do not repeat the same failed operation or report success without confirming the result.'),
    });
  }
  const returned = data.runs.find((r) => r.changesRequested);
  if (returned)
    items.push({
      id: returned.id,
      factoryId: returned.factoryId,
      title: 'Make sign-off easier',
      evidence:
        count(returned.changesRequested, 'decision') +
        ' to reject or send work back in the linked run. Review the operator’s feedback.',
      draft:
        'Give the operator a short checklist: acceptance criterion, supporting evidence, and remaining gaps. Identify unrelated changes and anything not tested. Do not ask for approval on the strength of a summary alone.',
    });
  const delayed = data.runs
    .filter((r) => r.waitMs > 30000 && r.workMs != null && r.waitMs > r.workMs && r.decisions > 0)
    .sort((a, b) => b.waitMs - a.waitMs)[0];
  if (delayed && !returned)
    items.push({
      id: delayed.id,
      factoryId: delayed.factoryId,
      title: 'Review took longer than execution',
      evidence:
        elapsed(delayed.waitMs) +
        ' in decisions or pauses vs ' +
        elapsed(delayed.workMs) +
        ' of work on this run. Keep approval, but make the handoff faster to review.',
      draft:
        'At handoff, put changed behavior, verified checks, and unresolved risks first. Point the reviewer to the relevant files and call out any acceptance criterion without evidence.',
    });
  const slow = data.nodes
    .filter((n) => n.type === 'agent' && n.medianMs > 0)
    .sort((a, b) => b.medianMs - a.medianMs)[0];
  if (slow && slow !== failed)
    items.push({
      id: slow.latest,
      factoryId: slow.factoryId,
      title: 'Check the scope of ' + slow.name,
      evidence:
        'Longest median agent attempt: ' +
        elapsed(slow.medianMs) +
        ' across ' +
        count(slow.timings.length, 'timed attempt') +
        '. Try narrower node instructions on the same task.',
      draft:
        'Start with the smallest set of files and tests relevant to the brief. Reuse verified findings from earlier steps, and inspect further only where the evidence is incomplete. Keep the required checks intact.',
    });
  return items.slice(0, 2);
}

function Lessons({ data, config, select, onLearn }) {
  const [error, setError] = useState('');
  const ideas = suggestions(data);
  return (
    <section className="an-card an-panel an-lessons">
      <div className="an-line">
        <h3>
          <Lightbulb size={18} /> Suggested improvements
        </h3>
      </div>
      {!ideas.length && (
        <p>
          No failed steps, returned work or timed agent attempts in this selection. Inspect a run for more context.
        </p>
      )}
      {ideas.map((item) => {
        const factory = config.factories.find((f) => f.id === item.factoryId);
        const otherProject = factory?.projectId !== data.runs.find(run => run.id === item.id)?.projectId;
        const saved = factory?.lessons?.includes(item.draft);
        const full = factory?.lessons?.length >= 12;
        const text = !factory
          ? 'Factory removed'
          : otherProject ? 'Switch to original project' : saved
            ? 'Lesson saved'
            : full
              ? 'Lesson limit reached'
              : 'Save lesson';
        return (
          <div className="an-idea" key={item.title + item.id}>
            <b>{item.title}</b>
            <p>{item.evidence}</p>
            <div className="an-actions">
              <button
                disabled={!factory || otherProject || saved || full}
                title={factory ? 'Review guidance for ' + factory.name : text}
                onClick={async () => {
                  setError('');
                  try {
                    await onLearn(item.factoryId, item.draft);
                  } catch (e) {
                    setError(e.message);
                  }
                }}
              >
                <BookMarked /> {text}
              </button>
              <button className="ghost" onClick={() => select(item.id)}>
                See evidence <ArrowUpRight />
              </button>
            </div>
          </div>
        );
      })}
      <Problem message={error} />
      <small>Review and edit a lesson before adding it to future agent prompts. No automatic changes.</small>
    </section>
  );
}

function AgentUsage({ data, setAgentVariant, select }) {
  const { runs, agentUsage: rows, agentVariant } = data;
  if (!rows.length && !agentVariant) return null;
  const revisions = new Map();
  const labelCounts = new Map();
  for (const run of runs) {
    const id = variantId(run);
    if (revisions.has(id)) continue;
    revisions.set(id, run);
    const name = label(run);
    labelCounts.set(name, (labelCounts.get(name) || 0) + 1);
  }
  return (
    <section className="an-card an-panel">
      <div className="an-line">
        <h3>Tokens by agent</h3>
        <select className="an-revision" aria-label="Filter agents by factory revision"
          value={agentVariant} onChange={(e) => setAgentVariant(e.target.value)}>
          <option value="">All revisions</option>
          {[...revisions].map(([id, run]) => (
            <option key={id} value={id}>
              {label(run)}{labelCounts.get(label(run)) > 1 ? ' · ' + run.factoryId : ''}
            </option>
          ))}
        </select>
      </div>
      <small>Input + output, including cached input. Partial totals include only reported usage.</small>
      <div className="an-scroll">
        <table className="an-table an-usage">
          <thead>
            <tr>
              <th>Agent node · Factory</th>
              <th>Attempts</th>
              <th>Commands</th>
              <th>Tokens</th>
              <th>Cached input</th>
              <th>Run</th>
            </tr>
          </thead>
          <tbody>
            {!rows.length && <tr><td colSpan={6}>No agent attempts for this revision.</td></tr>}
            {rows.map((row) => (
              <tr key={row.key}>
                <td>
                  <b>{row.name}</b>
                  <small>{row.factory}</small>
                  {row.partial && (
                    <small className="an-coverage">
                      {row.usagePartial ? 'Partial usage · last known counts' : !row.measured ? 'Usage unknown' : row.measured === row.attempts
                        ? 'Partial cache data'
                        : `Partial · ${row.measured}/${row.attempts} measured`}
                    </small>
                  )}
                </td>
                <td data-label="Attempts">{number(row.attempts)}</td>
                <td data-label="Commands">
                  {row.commandsUsed == null ? 'Unknown' : number(row.commandsUsed) +
                    (row.commandsMeasured < row.attempts ? ' (partial)' : '')}
                </td>
                <td data-label="Tokens"><b>{number(row.tokens)}</b></td>
                <td data-label="Cached input">{row.cached == null ? 'Unknown' : number(row.cached) + (row.cachePartial ? ' (partial)' : '')}</td>
                <td>
                  <button className="ghost" onClick={() => select(row.runId)}>
                    Open run <ArrowUpRight />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function NodeTable({ rows, select }) {
  const [sort, setSort] = useState('failures');
  const max = Math.max(1, ...rows.map((n) => n.medianMs));
  const ordered = sort === 'slowest' ? [...rows].sort((a, b) => b.medianMs - a.medianMs) : rows;
  if (!rows.length) return null;
  return (
    <section className="an-card an-panel">
      <div className="an-line">
        <h3>Node performance</h3>
        <div className="an-switch">
          {['failures', 'slowest'].map((key) => (
            <button key={key} aria-pressed={sort === key} onClick={() => setSort(key)}>
              {key === 'failures' ? 'Most failures' : 'Slowest'}
            </button>
          ))}
        </div>
      </div>
      <div className="an-scroll">
        <table className="an-table">
          <thead>
            <tr>
              <th>Node</th>
              <th>Attempts</th>
              <th>Failed</th>
              <th>Failure rate</th>
              <th>Median time</th>
              <th>Evidence</th>
            </tr>
          </thead>
          <tbody>
            {ordered.map((node) => {
              const failure = sort === 'failures' && node.failureRun;
              return (
                <tr key={node.key}>
                  <td>
                    <b>{node.name}</b>
                    <small>
                      {node.factory} · {node.type}
                    </small>
                  </td>
                  <td>{node.attempts}</td>
                  <td className={node.failed ? 'red' : ''}>{node.failed}</td>
                  <td>{percent(node.failed / node.attempts)}</td>
                  <td>
                    <div className="an-time">
                      <span className="an-track">
                        <i style={{ width: (100 * node.medianMs) / max + '%' }} />
                      </span>
                      {elapsed(node.medianMs)}
                    </div>
                  </td>
                  <td>
                    <button className="ghost" onClick={() => select(failure || node.latest)}>
                      {failure ? 'Last failure' : 'Latest run'} <ArrowUpRight />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <small>
        Completed and failed attempts, including earlier tries. Excludes approval gates and skipped steps. Parallel
        times overlap.
      </small>
    </section>
  );
}

function RunList({ runs, select, onReplay, config }) {
  const [limit, setLimit] = useState(6);
  return (
    <section className="an-card an-panel">
      <div className="an-line">
        <h3>Run evidence</h3>
        <small>{count(runs.length, 'run')}</small>
      </div>
      {runs.slice(0, limit).map((run) => (
        <div key={run.id} className="an-result">
          <button className="ghost" onClick={() => select(run.id)}>
            <span>
              <b>{run.brief}</b>
              <small>
                {label(run)} · {stamp(run.started)}
              </small>
            </span>
            <Status status={run.status} />
            <ChevronRight />
          </button>
          <button
            disabled={!config.factories.some((f) => f.id === run.factoryId)}
            onClick={() => onReplay(run.id)}
          >
            <RotateCcw /> Replay
          </button>
        </div>
      ))}
      {limit < runs.length && (
        <button className="ghost" onClick={() => setLimit(limit + 10)}>
          Show more
        </button>
      )}
    </section>
  );
}

function Benchmark({ runs, select, onReplay, config }) {
  const variants = [...new Set(runs.map(variantId))];
  const examples = new Map(variants.map((id) => [id, runs.find((r) => variantId(r) === id)]));
  const [selection, setSelection] = useState([]);
  const a = variants.includes(selection[0]) ? selection[0] : variants[1] || variants[0];
  const b = variants.includes(selection[1]) && selection[1] !== a ? selection[1] : variants.find((v) => v !== a);
  const { pairs, rows, left, right } = compareVariants(runs, a, b);
  const quality = compareQuality(pairs);
  const render = { rate: percent, count: number, duration: elapsed };
  const replay = runs.find((r) => variantId(r) === a && config.factories.some((f) => f.id === r.factoryId));
  return (
    <section className="an-card an-panel">
      <div className="an-line">
        <h3>
          <GitCompareArrows size={17} /> Matched tasks
        </h3>
        <small>
          {count(pairs.length, 'pair')} · {left} eligible tasks in A · {right} in B
        </small>
      </div>
      <p>
        Compare two saved factory revisions using the latest result on each shared task. The brief, acceptance
        criteria, project and source revision must match.
      </p>
      <div className="an-variants">
        {[a, b].map((id, index) => (
          <label key={index}>
            <strong>{index ? 'B' : 'A'}</strong>
            <select
              aria-label={index ? 'Comparison B' : 'Baseline A'}
              value={id || ''}
              disabled={!id}
              onChange={(e) => setSelection(index ? [a, e.target.value] : [e.target.value, b])}
            >
              {!id && <option value="">No second revision yet</option>}
              {variants.map((key) => (
                <option key={key} value={key} disabled={key === (index ? a : b)}>
                  {label(examples.get(key))} · {count(examples.get(key).lessons, 'lesson')}
                </option>
              ))}
            </select>
          </label>
        ))}
        <button disabled={!b} onClick={() => setSelection([b, a])}>
          Swap A/B
        </button>
      </div>
      {pairs.length ? (
        <>
          {(quality.lost > 0 || quality.regressed > 0) && (
            <p className="error">
              Do not promote B on speed alone. {quality.regressed} previously completed task(s) did not finish
              successfully, and {quality.lost} passing pair(s) lost or changed verification evidence. Compare
              checks, scenarios, reviews and approvals before adopting it.
            </p>
          )}
          {quality.unverified > 0 && (
            <p className="amber">
              {quality.unverified} baseline task(s) had no completed check or approval to compare.
            </p>
          )}
          <div className="an-scroll">
            <table className="an-table">
              <thead>
                <tr>
                  <th>Measure</th>
                  <th>Pairs</th>
                  <th>A</th>
                  <th>B</th>
                  <th>B − A</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const diff = row.b - row.a;
                  return (
                    <tr key={row.label}>
                      <td>{row.label}</td>
                      <td>{row.count}</td>
                      <td>{render[row.type](row.a)}</td>
                      <td>{render[row.type](row.b)}</td>
                      <td>
                        {!row.count
                          ? '—'
                          : (diff > 0 ? '+' : diff < 0 ? '−' : '') +
                            (row.type === 'rate'
                              ? number(Math.abs(diff * 100)) + ' pp'
                              : render[row.type](Math.abs(diff)))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p>
            Work time and token medians include only pairs that completed on both sides with recorded data. Rates
            use percentage points (pp).
          </p>
          <small>
            {pairs.length === 1 ? 'One task is not a trend. ' : ''}These are observed differences, not a controlled
            experiment. Model settings, checks, and runtime conditions can differ.
          </small>
          <div className="an-pairs">
            {pairs.map(([one, two]) => (
              <div key={one.id}>
                <span>{one.brief}</span>
                {[one, two].map((r, i) => (
                  <button key={r.id} onClick={() => select(r.id)}>
                    {i ? 'B' : 'A'} <Status status={r.status} /> <ArrowUpRight />
                  </button>
                ))}
              </div>
            ))}
          </div>
        </>
      ) : (
        <div className="an-empty">
          <FlaskConical size={25} />
          <b>{b ? 'No matching tasks in these revisions' : 'Create a second live result'}</b>
          <p>
            Save one change to the factory, then replay the same task on the same source. Keep the acceptance
            criteria fixed.
          </p>
          {replay && (
            <button onClick={() => onReplay(replay.id)}>
              <RotateCcw /> Replay a task from A
            </button>
          )}
        </div>
      )}
    </section>
  );
}

export function Analytics({ config, select, onLearn, onReplay, onCases }) {
  const [records, setRecords] = useState(null),
    [mode, setMode] = useState('live'),
    [factory, setFactory] = useState('');
  const [error, setError] = useState(''),
    [refresh, reload] = useState(0),
    [busy, setBusy] = useState(false);
  const [tab, setTab] = useState('overview');
  useEffect(() => {
    let ignore = false,
      timer;
    async function load() {
      try {
        setBusy(true);
        const data = await api('metrics');
        if (ignore) return;
        setRecords(data);
        setError('');
        if (data.some((r) => !r.finished)) timer = setTimeout(load, 10000);
      } catch (e) {
        if (!ignore) setError(e.message);
      } finally {
        if (!ignore) setBusy(false);
      }
    }
    load();
    return () => {
      ignore = true;
      clearTimeout(timer);
    };
  }, [refresh]);
  const live = mode === 'live';
  const [agentVariant, setAgentVariant] = useState('');
  const data = useMemo(() => analyzeRuns(records || [], mode, factory, agentVariant),
    [records, mode, factory, agentVariant]);
  useEffect(() => {
    if (agentVariant && !data.agentVariant) setAgentVariant('');
  }, [agentVariant, data.agentVariant]);
  const factories = new Map(config.factories.map((f) => [f.id, f.name]));
  for (const run of records || [])
    if (!factories.has(run.factoryId)) factories.set(run.factoryId, run.name + ' (removed)');
  return (
    <main className="page analytics">
      <div className="inner">
        <header>
          <div>
            <h1>Analytics</h1>
            <p>Inspect outcomes and test improvements against earlier runs.</p>
          </div>
          <div className="an-actions">
            {tab === 'compare' && (
              <button type="button" onClick={() => onCases(factory)}>
                <FlaskConical />
                Test cases
              </button>
            )}
            <div className="an-switch">
              {['live', 'preview'].map((key) => (
                <button
                  key={key}
                  aria-pressed={mode === key}
                  onClick={() => {
                    setMode(key);
                    setTab('overview');
                  }}
                >
                  {key === 'live' ? 'Live runs' : 'Previews'}
                </button>
              ))}
            </div>
            <IconButton
              icon={RefreshCw}
              label="Refresh analytics"
              disabled={busy}
              onClick={() => reload(refresh + 1)}
            />
          </div>
        </header>
        <div className="an-line an-toolbar">
          <div className="an-tabs">
            <button aria-pressed={tab === 'overview'} onClick={() => setTab('overview')}>
              <BarChart3 />
              Overview
            </button>
            {live && (
              <button aria-pressed={tab === 'compare'} onClick={() => setTab('compare')}>
                <GitCompareArrows />
                Compare revisions
              </button>
            )}
            {live && (
              <button aria-pressed={tab === 'improvements'} onClick={() => setTab('improvements')}>
                Improvements
              </button>
            )}
          </div>
          <select value={factory} onChange={(e) => setFactory(e.target.value)} aria-label="Filter by factory">
            <option value="">All factories</option>
            {[...factories].map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
        <Problem message={error} />
        {!live && (
          <p className="an-note">
            Simulation only. Preview timing and outcomes are not measures of agent performance.
          </p>
        )}
        {!records && !error && <p>Reading run history…</p>}
        {tab === 'improvements' && (
          <Improvements {...{ config, select, factory, refresh }} />
        )}
        {tab !== 'improvements' && records && !data.runs.length && (
          <section className="an-card an-empty">
            <BarChart3 size={28} />
            <h3>No finished {live ? 'live runs' : 'previews'} here yet</h3>
            <p>
              {live
                ? 'Run a factory in live mode to measure work, decisions and outcomes. Previews stay separate.'
                : 'Start a preview from the factory to record a simulation.'}
            </p>
            {data.excluded > 0 && <small>{count(data.excluded, 'run')} unfinished, stopped or interrupted.</small>}
          </section>
        )}
        {tab !== 'improvements' && data.runs.length > 0 && (
          <>
            {tab === 'compare' ? (
              <Benchmark key={factory} runs={data.runs} select={select} onReplay={onReplay} config={config} />
            ) : (
              <>
                <Summary data={data} live={live} />
                <div className={'an-grid' + (live ? '' : ' an-preview')}>
                  <RunTrend data={data} select={select} live={live} />
                  {live && <Lessons data={data} config={config} select={select} onLearn={onLearn} />}
                </div>
                {live && <AgentUsage data={data} setAgentVariant={setAgentVariant} select={select} />}
                <NodeTable rows={data.nodes} select={select} />
              </>
            )}
            <RunList key={mode + factory} runs={data.runs} select={select} onReplay={onReplay} config={config} />
            <details className="an-method">
              <summary>
                How this is measured · {count(data.runs.length, 'result')} included · {number(data.excluded)}{' '}
                excluded
              </summary>
              <p>
                Completion means the factory reached its final step, not that a release was deployed or free of
                defects. Completed, failed and rejected runs count; in-progress, stopped and interrupted runs do
                not. A retry belongs to its original run.
              </p>
              <p>
                Duration excludes idle time between retries. Work is elapsed time less recorded approval waits and
                pauses. The separate medians need not add up. {data.timed} of {data.runs.length} results have a
                timing breakdown.
              </p>
              {live && (
                <p>
                  Reported usage sums input and output tokens across attempts. Cached input is already included.{' '}
                  {data.incomplete} runs have missing or partial usage. These counts are not billing estimates.
                  Node rankings combine matching node IDs across revisions of a factory.
                </p>
              )}
            </details>
          </>
        )}
      </div>
    </main>
  );
}
