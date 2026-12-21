import { useMemo, useState } from 'react';
import { ProjectSettings } from './project-settings.jsx';
import { ProfileFacts, Source } from './projects.jsx';
import { projectFields } from '../shared/project-binding.mjs';
import { switchProject } from '../shared/projects.mjs';
import {
  ArrowUp,
  ArrowDown,
  Plus,
  Trash2,
  FolderGit2,
  Play,
  Search,
  ArrowLeft,
  Bot,
  PanelsTopLeft,
  Boxes,
  FileSearch,
  MonitorCheck,
  Server,
  Braces,
  FilePenLine,
  ListChecks,
  ClipboardCheck,
  CircleCheck,
  GitBranch,
  TerminalSquare,
  ShieldCheck,
  FileCode2,
  PackageCheck,
  FileJson,
  FileCheck2,
  ScanSearch,
  ListPlus,
  BookOpen,
  TestTube2,
} from 'lucide-react';
import {
  allNodes,
  art,
  efforts,
  checks,
  example,
  configureFoundry,
  quickCoverage,
  starterAgents,
  byId,
  types,
  programs,
  targets,
  routedTemplate,
  operations,
  diffAssertions,
  jsonAssertions,
  jsonTypes,
  pruneReferences,
} from '../shared/blueprint.mjs';
import { ancestorIds, edgesFor } from '../shared/graph.mjs';
import { api, Dialog, Field, Toggle, Info, Problem, IconButton, field, uid, copy } from './common';
import { Sprite } from './sprites';
import { Preflight } from './preflight';
import './library.css';

function agentNameExists(list, obj) {
  return list.some((a) => a.id !== obj.id && a.name.toLowerCase() === obj.name.trim().toLowerCase());
}
function freshName(list, base) {
  let name = base.slice(0, 60);
  for (let i = 2; agentNameExists(list, { name }); i++) name = base.slice(0, 54) + ' ' + i;
  return name;
}
export function AgentForm({ config, agent, fork, save, close }) {
  const source = fork && (fork === true ? agent : fork);
  const editing = agent && !source;
  const [a, set] = useState(() =>
    source
      ? { ...copy(source), id: uid(), name: freshName(config.agents, source.name.slice(0, 54) + ' copy') }
      : agent || {
          id: uid(),
          icon: 'bot',
          name: '',
          model: '',
          effort: '',
          timeout: 600,
          prompt: '',
          access: 'read-only',
        },
  );
  const usage = config.factories.filter((f) => allNodes(f).some((n) => n.agentId === a.id));
  const parked = (config.bindings || []).filter(b => b.nodes.some(n => n.agentId === a.id));
  async function submit() {
    if (agentNameExists(config.agents, a)) throw new Error('An agent with that name already exists.');
    const next = copy(config);
    const clean = { ...a, name: a.name.trim(), model: a.model.trim() };
    if (editing) Object.assign(byId(next.agents, a.id), clean);
    else next.agents.push(clean);
    await save(next);
  }
  return (
    <Dialog
      title={editing ? 'Edit agent' : source ? 'Duplicate agent' : 'New agent'}
      subtitle={
        source
          ? 'An independent copy of ' + source.name + '. Existing assignments won’t change.'
          : 'Reusable instructions for a fresh local Codex session.'
      }
      close={close}
      onSave={submit}
      saveLabel={editing ? 'Save changes' : 'Create agent'}
      onDelete={
        editing && !usage.length && !parked.length
          ? () => save({ ...config, agents: config.agents.filter((o) => o.id !== a.id) })
          : null
      }
    >
      <Field label="Name">
        <input required maxLength={60} placeholder="Documentation writer" {...field(a, set, 'name')} />
      </Field>
      <div className="avatars">
        {art.map((id) => (
          <button
            type="button"
            key={id}
            aria-label={id + ' avatar'}
            aria-pressed={a.icon === id}
            onClick={() => set({ ...a, icon: id })}
          >
            <Sprite id={id} size={53} />
          </button>
        ))}
      </div>
      <Field label="Role instructions">
        <textarea
          required
          rows={5}
          maxLength={12000}
          placeholder="What should this agent do? What should it hand off?"
          {...field(a, set, 'prompt')}
        />
      </Field>
      <div className="cols">
        <Field label="Workspace access">
          <select {...field(a, set, 'access')}>
            <option value="read-only">Read only</option>
            <option value="workspace-write">Workspace write</option>
          </select>
        </Field>
        <Field label="Timeout (seconds)">
          <input
            required
            type="number"
            min={30}
            max={3600}
            value={a.timeout}
            onChange={(e) => set({ ...a, timeout: e.target.value === '' ? '' : Number(e.target.value) })}
          />
        </Field>
        <Field label="Workspace commands per attempt" hint="0 = off. Stops on the first command over the limit.">
          <input type="number" min={0} max={200} step={1} value={a.maxCommands ?? ''}
            placeholder="0" onChange={(e) => set({ ...a, maxCommands: e.target.value === '' ? undefined : Number(e.target.value) })} />
        </Field>
        <Field label="Model ID">
          <input placeholder="Codex default" maxLength={120} {...field(a, set, 'model')} />
        </Field>
        <Field label="Reasoning effort">
          <select {...field(a, set, 'effort')}>
            {efforts.map((v) => (
              <option key={v} value={v}>
                {v || 'Codex default'}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <small>
        Use defaults unless your signed-in account supports a specific model and effort. This profile belongs to
        Foundry and won’t change global Codex settings.
      </small>
      {!!usage.length && (
        <Info>
          Used by {usage.map((f) => f.name).join(', ')}. Edits apply to future runs. Unassign this agent before
          removing it.
        </Info>
      )}
      {!!parked.length && <Info>This agent is also assigned in {parked.length} saved workflow
        {parked.length === 1 ? '' : 's'}. Changes apply when switching back.</Info>}
    </Dialog>
  );
}
function templateFor(template, factory) {
  if (template === 'routed') return routedTemplate();
  if (template === 'current') return copy(factory);
  const f = copy(example);
  if (template === 'blank') {
    f.layers = [f.layers[0], { id: uid(), name: 'Work', nodes: [] }, f.layers.at(-1)];
    f.repair = false;
    f.maxRepairs = 0;
  }
  if (template === 'assessment') {
    f.layers = [f.layers[0], f.layers[1], f.layers.at(-1)];
    const [input, inspect, output] = f.layers;
    Object.assign(input.nodes[0], {
      brief: 'Assess the existing project and recommend the highest-impact improvement.',
      criteria:
        'Explain the current behavior with file references. Separate observations from suggestions. Give one practical experiment to verify the recommendation.',
    });
    inspect.name = 'Assessment';
    Object.assign(inspect.nodes[0], {
      name: 'Project assessment',
      instructions:
        'No changes are requested. Report observed behavior, constraints and a prioritized improvement plan based on the files present.',
    });
    Object.assign(output.nodes[0], { name: 'Assessment report', filename: 'assessment', patch: false });
    f.repair = false;
    f.maxRepairs = 0;
  }
  if (template === 'standard') f.requireApproval = true;
  return f;
}
function bindStarterProfiles(next, f) {
  for (const original of starterAgents) {
    const assigned = allNodes(f).filter((n) => n.agentId === original.id);
    if (!assigned.length) continue;
    let agent = next.agents.find((a) =>
      ['prompt', 'access', 'model', 'effort', 'timeout', 'maxCommands'].every((k) => a[k] === original[k]),
    );
    if (!agent) {
      agent = { ...original, id: uid(), name: freshName(next.agents, original.name) };
      next.agents.push(agent);
    }
    for (const n of assigned) n.agentId = agent.id;
  }
}
function appliedChecks(updated) {
  const draft = copy(updated);
  for (const n of allNodes(draft)) {
    if (n.type === 'check' && n.name === 'Patch integrity' && n.checks.length > 1) n.name = 'Project checks';
  }
  return draft;
}
function workspaceKey(factory) {
  return factory.projectId ? 'profile:' + factory.projectId : factory.source ? 'git' : 'sample';
}
export function FactoryForm({ config, factory, close, save, create }) {
  // A draft copied from another factory must not preview its repair history.
  const [factoryId] = useState(() => create ? uid() : factory.id);
  const [name, setName] = useState(create ? '' : factory.name);
  const [template, setTemplate] = useState(create ? 'standard' : 'current');
  const [draft, setDraft] = useState(() => templateFor(template, factory));
  const repairs = draft.repair !== false && (draft.maxRepairs ?? 1) > 0;
  const adaptive = repairs && draft.repairMode !== 'direct';
  const resetting = !create && draft.repairMemoryId !== factory.repairMemoryId;
  const [workspace, setWorkspace] = useState(() => workspaceKey(draft));
  const [local, setLocal] = useState(() => workspace === 'git' ? projectFields(draft) : { source: '', ref: '' });
  const [self, setSelf] = useState(null);
  const custom = workspace === 'git';
  const project = workspace !== 'sample';
  const [recommendation, setRecommendation] = useState(null);
  const [settingUp, setSettingUp] = useState(false);
  const [setupError, setSetupError] = useState('');
  function selectWorkspace(key) {
    setWorkspace(key);
    setRecommendation(null);
    setSetupError('');
    setSelf(null);
    setLocal({ source: '', ref: '' });
  }
  async function useFoundry() {
    setSettingUp(true);
    setSetupError('');
    try {
      const target = await api('self-project', { factoryId: create ? undefined : factory.id });
      const reuse = view?.projectId && view.fullVerification && view.source === target.source && view.ref === target.ref;
      selectWorkspace(reuse ? workspace : 'git');
      if (!reuse) setLocal({ source: target.source, ref: target.ref, fullVerification: true });
      setSelf(target);
    } catch (error) {
      setSetupError(error.message);
    } finally {
      setSettingUp(false);
    }
  }
  // Always project from the original binding. Browsing destinations must not
  // park settings for a project the operator never actually saves.
  const { next, view, problem } = useMemo(() => {
    if (custom && !local.source.trim()) return {};
    try {
      const base = copy(config);
      const original = { ...copy(draft), id: factoryId };
      if (create) {
        if (template !== 'current') bindStarterProfiles(base, original);
        base.factories.push(original);
      } else base.factories = base.factories.map(f => f.id === factoryId ? original : f);
      const target = custom ? { source: local.source.trim(), ref: (local.ref || '').trim() }
        : workspace === 'sample' ? '' : workspace.slice('profile:'.length);
      const next = switchProject(base, factoryId, target);
      const view = byId(next.factories, factoryId);
      if (custom) Object.assign(view, local, target);
      if (self) Object.assign(view, configureFoundry(view, self));
      if (view.fullVerification || view.verification) view.requireApproval = true;
      // Adopt only checks; a regenerated starter role can have a new ID.
      if (recommendation) {
        const proposed = allNodes(recommendation);
        for (const node of allNodes(view)) {
          if (node.type !== 'check') continue;
          const { name, checks, argv } = byId(proposed, node.id);
          Object.assign(node, { name, checks });
          if (checks.includes('command')) node.argv = argv;
          else delete node.argv;
        }
      }
      return { next, view };
    } catch (error) {
      return { problem: error.message };
    }
  }, [config, factoryId, create, template, draft, workspace, custom, local, self, recommendation]);
  function changeTemplate(key) {
    const next = templateFor(key, factory);
    setTemplate(key);
    setDraft(next);
    selectWorkspace(workspaceKey(next));
    if (workspaceKey(next) === 'git') setLocal(projectFields(next));
  }
  function submit() {
    if (!view) throw new Error(problem || 'Enter an absolute local repository path.');
    const f = { ...copy(view), name: name.trim() };
    if (agentNameExists(next.factories, f)) throw new Error('That factory name is in use.');
    return save({ ...next, factories: next.factories.map(item => item.id === f.id ? f : item) }, f.id);
  }
  function remove() {
    const factories = config.factories.filter((f) => f.id !== factory.id);
    return save({ ...config, factories }, factories[0].id);
  }
  return (
    <Dialog
      title={create ? 'New factory' : 'Factory settings'}
      close={close}
      onSave={submit}
      disabled={settingUp || !!problem}
      saveLabel={create ? 'Create factory' : 'Save changes'}
      wide
      onDelete={!create && config.factories.length > 1 ? remove : null}
    >
      {create && template === 'routed' && (
        <Info>
          After writing, route documentation-only changes to a patch check and code changes to a test suite. Both
          must pass review and approval. Scan a Git project to choose its test suite.
        </Info>
      )}
      <div className={create ? 'cols' : ''}>
        <Field label="Factory name">
          <input
            required
            maxLength={60}
            placeholder="Feature delivery"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </Field>
        {create && (
          <Field label="Starting point">
            <select value={template} disabled={settingUp} onChange={(e) => changeTemplate(e.target.value)}>
              <option value="standard">Feature delivery · 6 layers</option>
              <option value="routed">Routed delivery · Docs or code</option>
              <option value="assessment">Read-only project assessment</option>
              <option value="current">Duplicate {factory.name}</option>
              <option value="blank">Blank · Brief and output only</option>
            </select>
          </Field>
        )}
      </div>
      <Field label="Workspace source">
        <select value={workspace} disabled={settingUp} onChange={(e) => selectWorkspace(e.target.value)}>
          <option value="sample">Shipping calculator · Bundled example</option>
          <option value="git">Local Git project · Committed files</option>
          {!!config.projects?.length && (
            <optgroup label="Saved projects">
              {config.projects.map(p => <option key={p.id} value={'profile:' + p.id}>{p.name}</option>)}
            </optgroup>
          )}
        </select>
      </Field>
      {view?.projectId && (
        <Info>
          <b>{view.projectName}</b> · Edit shared settings in Projects.
          <Source project={view} />
          <ProfileFacts project={view} />
        </Info>
      )}
      {(workspace !== workspaceKey(draft) || custom) && (
        <small>On first use, tasks, custom prompts and checks reset. Returning to a project restores compatible
          settings. Scan the destination before running.</small>
      )}
      <details>
        <summary>Optional · Maintain Foundry itself</summary>
        <small>For other projects use Local Git project and Scan project. This shortcut selects this installation and replaces check suites with Foundry checks.</small>
        <button type="button" disabled={settingUp} onClick={useFoundry}>
          {settingUp ? 'Preparing worktree…' : 'Use this Foundry'}
        </button>
      </details>
      <Problem message={setupError || problem} />
      {custom && (
        <>
          <div className="cols factory-source">
            <Field label="Absolute repository path">
              <input
                required
                value={local.source}
                maxLength={1024}
                onChange={(e) => {
                  const source = e.target.value;
                  if (source.trim() !== local.source.trim()) {
                    setSelf(null);
                    setLocal({ source, ref: self ? '' : local.ref });
                  } else setLocal({ ...local, source });
                  setRecommendation(null);
                }}
                placeholder="C:\Code\my-project"
              />
            </Field>
            <Field label="Branch, tag or commit">
              <input
                value={local.ref || ''}
                readOnly={!!self}
                maxLength={256}
                onChange={(e) => {
                  setLocal({ ...local, ref: e.target.value });
                  setRecommendation(null);
                }}
                placeholder="HEAD"
              />
            </Field>
          </div>
          <small>
            Saving creates a separate project profile. Use a trusted local Git root. Runs use committed files,
            not uncommitted edits, installed dependencies or remote credentials.
          </small>
          {view && !view.fullVerification && <ProjectSettings
            factory={view} onChange={updated => {
              setLocal({ ...projectFields(updated), source: local.source, ref: local.ref });
              setRecommendation(null);
            }} />}
        </>
      )}
      {!project && (
        <small>Each run starts from a clean copy of the bundled JavaScript shipping calculator.</small>
      )}
      {view && (
        <Preflight key={workspace} factory={view} onApply={async (updated) => setRecommendation(appliedChecks(updated))} />
      )}
      {!!recommendation && (
        <small className="lib-success">
          Recommended checks added to this draft. Save the factory to keep them.
        </small>
      )}
      <div className="cols">
        <Field
          label="Repair attempts per run"
          hint="Shared by automated retries and changes requested at a human gate."
        >
          <select
            value={draft.repair === false ? 0 : (draft.maxRepairs ?? 1)}
            onChange={(e) =>
              setDraft({ ...draft, maxRepairs: Number(e.target.value), repair: e.target.value !== '0' })
            }
          >
            {[0, 1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n ? n + ' attempt' + (n === 1 ? '' : 's') : 'Off'}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Review reserve" hint="Tokens held for pending independent review.">
          <input required type="number" min={0} max={Math.max(0, (draft.tokenBudget || 0) - 1)}
            value={draft.reviewReserve ?? 0}
            onChange={(e) => setDraft({ ...draft, reviewReserve: e.target.value === '' ? '' : Number(e.target.value) })} />
        </Field>
        <Field label="Token budget per run" hint="0 = unlimited. Interrupts at model response boundaries, not a hard billing cap.">
          <input
            required
            type="number"
            min={0}
            max={100000000}
            step={1}
            value={draft.tokenBudget ?? 0}
            onChange={(e) =>
              setDraft({ ...draft, tokenBudget: e.target.value === '' ? '' : Number(e.target.value) })
            }
          />
        </Field>
      </div>
      {repairs && (
        <Toggle
          label="Adaptive repairs"
          value={adaptive}
          set={(enabled) => setDraft({ ...draft, repairMode: enabled ? 'adaptive' : 'direct' })}
          hint={draft.repairMode === 'direct'
            ? 'Direct retries send the latest failure back to the writer without changing strategy.'
            : (draft.maxRepairs ?? 1) === 1
              ? 'One repair is available. Allow two or more for a change of strategy if the first fix fails.'
              : 'Repeated failures can send work back to a read-only planner once. The repair limit, token budget and review reserve still apply.'}
        />
      )}
      {(adaptive || resetting) && (
        <div className="repair-learning">
          {adaptive && (
            <Toggle
              label="Learn from past repairs"
              value={draft.learnRepairs !== false}
              set={learnRepairs => setDraft({ ...draft, learnRepairs })}
              hint="Use verified results from matching live runs to choose a first repair. No extra attempts or automatic approvals."
            />
          )}
          {resetting ? (
            <div className="row wrap">
              <small>Saving starts fresh for this factory. Run history stays intact.</small>
              <button type="button" onClick={() => setDraft({ ...draft, repairMemoryId: factory.repairMemoryId })}>
                Undo reset
              </button>
            </div>
          ) : !create && draft.learnRepairs !== false && (
            <button type="button" onClick={() => setDraft({ ...draft, repairMemoryId: uid() })}>
              Reset repair learning
            </button>
          )}
        </div>
      )}
      <Toggle
          value={!!view?.fullVerification || !!view?.verification || !!draft.requireApproval}
          set={(requireApproval) => setDraft({ ...draft, requireApproval: !!view?.verification || !!view?.fullVerification || requireApproval })}
        label="Require human approval before delivery"
        hint="Stops delivery unless an approval gate has cleared the final changes. Add a gate in the designer."
      />
      {custom && !self && view && !local.verification && !local.scope && !local.guards && (
        <Toggle
          value={!!local.fullVerification}
          set={(fullVerification) => {
            setLocal({ ...local, fullVerification });
            setRecommendation(null);
          }}
          label="Require full Foundry verification"
          hint="Only for this Foundry’s linked worktree. Requires a final approval gate and explicit host execution consent."
        />
      )}
      {view?.fullVerification && <Info>{quickCoverage}</Info>}
      {!create && config.factories.length > 1 && <small>Removing this factory keeps its run history.</small>}
    </Dialog>
  );
}
export function LayerForm({ config, factory, close, save }) {
  const [layers, set] = useState(copy(factory.layers));
  const update = (index, name) => set(layers.map((l, i) => (i === index ? { ...l, name } : l)));
  const swap = (i, j) => {
    const next = [...layers];
    [next[i], next[j]] = [next[j], next[i]];
    set(next);
  };
  function submit() {
    const next = copy(config);
    const changed = byId(next.factories, factory.id);
    changed.layers = copy(layers);
    pruneReferences(changed, next.agents);
    return save(next);
  }
  return (
    <Dialog
      title="Manage layers"
      close={close}
      onSave={submit}
      subtitle={
        factory.edges
          ? 'Manual routes stay connected unless a move would make them point backwards.'
          : 'New layers connect to their neighbors automatically.'
      }
    >
      <div className="list">
        {layers.map((l, i) => {
          const end = !i || i === layers.length - 1;
          return (
            <div className="row layer-edit" key={l.id}>
              <code>{String(i + 1).padStart(2, '0')}</code>
              <input
                value={l.name}
                required
                aria-label={'Layer ' + (i + 1)}
                maxLength={60}
                onChange={(e) => update(i, e.target.value)}
              />
              <small>
                {l.nodes.length} {l.nodes.length === 1 ? 'node' : 'nodes'}
              </small>
              <IconButton
                icon={ArrowUp}
                label="Move earlier"
                disabled={end || i === 1}
                onClick={() => swap(i, i - 1)}
              />
              <IconButton
                icon={ArrowDown}
                label="Move later"
                disabled={end || i === layers.length - 2}
                onClick={() => swap(i, i + 1)}
              />
              <IconButton
                icon={Trash2}
                label="Remove empty layer"
                disabled={end || !!l.nodes.length}
                onClick={() => set(layers.filter((x) => x.id !== l.id))}
              />
            </div>
          );
        })}
      </div>
      <button
        type="button"
        disabled={layers.length >= 16}
        onClick={() => set([...layers.slice(0, -1), { id: uid(), name: 'New layer', nodes: [] }, layers.at(-1)])}
      >
        <Plus />
        Add layer
      </button>
      <small>
        Move or remove all nodes to delete a layer. Intake and output stay at the ends. Add nodes to empty layers
        before running. Reordering drops connections, context and repair targets that can no longer point to the
        right stage.
      </small>
    </Dialog>
  );
}
const roles = [
  [
    'Plan',
    'Requirements analyst',
    FileSearch,
    'planner',
    'Turn a broad brief into testable outcomes.',
    'Translate the task into concrete user outcomes, assumptions and acceptance cases. Identify conflicting requirements or missing constraints. Return a small checklist for the developer. Do not edit files.',
  ],
  [
    'Plan',
    'Architect',
    Boxes,
    'planner',
    'Map ownership, constraints and integration points.',
    'Trace relevant entry points, data ownership and lifecycle in the actual repository. Recommend the least invasive design and note migration, compatibility and rollback risks. Cite paths and identify checks. Read only.',
  ],
  [
    'Build',
    'Frontend developer',
    PanelsTopLeft,
    'developer',
    'Implement a UI change with accessible states.',
    'Own only the requested UI, styles and related tests. Reuse existing components and tokens. Cover keyboard, loading, error, empty and narrow-screen behavior where relevant. Verify and report limitations.',
    'write',
  ],
  [
    'Build',
    'Backend developer',
    Server,
    'developer',
    'Implement service logic and preserve contracts.',
    'Implement the scoped service or data-layer change. Trace ownership, validate inputs, preserve external contracts and failure behavior, and add focused tests. Report compatibility and migration implications.',
    'write',
  ],
  [
    'Build',
    'Feature developer',
    Braces,
    'developer',
    'Make a scoped end-to-end change.',
    starterAgents[1].prompt,
    'write',
  ],
  [
    'Build',
    'Test author',
    TestTube2,
    'terminal',
    'Add regression and boundary coverage.',
    'Edit only test files and fixtures for the requested behavior. Add a failing regression case when appropriate, use explicit expected values and cover important edge cases. Never weaken assertions to force success. Report the observed outcomes.',
    'write',
  ],
  [
    'Verify',
    'Code reviewer',
    ScanSearch,
    'reviewer',
    'Independently review code and block on defects.',
    starterAgents[2].prompt,
    'review',
  ],
  [
    'Verify',
    'QA analyst',
    MonitorCheck,
    'reviewer',
    'Probe behavior against the task criteria.',
    'Compare observable behavior with each acceptance criterion. Try focused counterexamples and boundary inputs. Separate executed results from source inference, and report any material gaps. Do not edit files. Mark an unmet requirement as blocking.',
    'review',
  ],
  [
    'Verify',
    'Accessibility review',
    CircleCheck,
    'shield',
    'Check focus, semantics and interaction states.',
    'Review keyboard paths, labels, focus management, screen-reader semantics and state changes in the relevant UI. Cite user impact and specific locations. Distinguish observed results from manual checks still needed. Do not edit files.',
    'review',
  ],
  [
    'Deliver',
    'Documentation writer',
    FilePenLine,
    'bot',
    'Update project guidance to match the code.',
    'Update only the documentation affected by this change. Use actual commands, names and defaults from the project. Explain user-facing behavior with a small example and note verified limitations. Do not edit production code.',
    'write',
  ],
  [
    'Deliver',
    'Release notes',
    BookOpen,
    'bot',
    'Summarize changes and remaining rollout risks.',
    'Read the actual patch and prior verification results. Write concise user-facing release notes, prerequisites, migration steps if needed and a rollback recommendation. Distinguish passing checks from unverified behavior. Return the notes only. Do not edit files.',
  ],
];
function library(config, factory) {
  const options = [];
  function add(group, name, icon, summary, settings, profile) {
    options.push({ group, name, icon, summary, settings: { name, ...settings }, profile });
  }
  for (const [group, name, icon, avatar, summary, prompt, mode] of roles) {
    const write = mode === 'write';
    add(
      group,
      name,
      icon,
      summary,
      { type: 'agent', review: mode === 'review', instructions: '' },
      {
        name,
        icon: avatar,
        prompt,
        model: '',
        effort: '',
        timeout: write ? 900 : 420,
        access: write ? 'workspace-write' : 'read-only',
      },
    );
  }
  add(
    'Verify',
    'Acceptance scenario',
    ClipboardCheck,
    'Require files or text independently of code in the workspace.',
    { type: 'scenario', assertions: [{ path: '', operator: 'includes', value: '' }] },
  );
  add('Verify', 'JSON contract', ClipboardCheck, 'Check a type or exact scalar by JSON Pointer. Example: result.json → /items/0/ready equals true.', {
    type: 'scenario',
    assertions: [{ path: 'result.json', operator: 'jsonEquals', pointer: '/items/0/ready', value: 'true' }],
  });
  add('Verify', 'Required files', FileCheck2, 'Check for expected deliverables in the run copy.', {
    type: 'scenario',
    assertions: [{ path: '', operator: 'exists' }],
  });
  add('Verify', 'Forbidden files', ShieldCheck, 'Block a file that should not be in the run copy.', {
    type: 'scenario',
    assertions: [{ path: '', operator: 'absent' }],
  });
  for (const [id, [name, description]] of Object.entries(checks)) {
    if (id === 'scenario' && factory.source) continue;
    add(
      'Verify',
      name,
      {
        changes: ListChecks,
        syntax: FileCode2,
        tests: TestTube2,
        command: TerminalSquare,
        scenario: ClipboardCheck,
      }[id],
      description,
      { type: 'check', checks: [id], ...(id === 'command' ? { argv: ['node', '--test'] } : {}) },
    );
  }
  add('Verify', 'Change scope', ClipboardCheck, 'Block an empty diff or changes outside allowed paths.', {
    type: 'scenario', assertions: [{ operator: 'within', path: '' }],
  });
  add('Verify', 'Protected paths', ClipboardCheck, 'Block any diff touching protected files or directories.', {
    type: 'scenario', assertions: [{ operator: 'protected', path: '' }],
  });
  add('Flow', 'Changed paths?', GitBranch, 'Route Yes if any path in the diff matches a file or subtree.', {
    type: 'condition', target: 'changes', operator: 'changed', path: '', previewBranch: 'yes',
  });
  add('Flow', 'Docs only?', GitBranch, 'Route by changed file extensions, including deletions and renames.', {
    type: 'condition',
    target: 'docs',
    operator: 'docs',
    previewBranch: 'no',
  });
  add('Flow', 'Conditional branch', GitBranch, 'Route Yes or No based on task text, earlier results or a file.', {
    type: 'condition',
    target: 'brief',
    operator: 'includes',
    value: '',
    previewBranch: 'yes',
  });
  add('Flow', 'Human approval', ShieldCheck, 'Wait for an explicit decision on the current evidence.', {
    type: 'gate',
    instructions:
      'Compare the current changes and verification evidence against the acceptance criteria. Reject if a required result is missing or incorrect.',
  });
  add('Flow', 'Plan sign-off', ClipboardCheck, 'Pause before the writer starts.', {
    type: 'gate',
    instructions:
      'Confirm the plan addresses the brief, limits its scope and includes a practical verification step. Reject if material assumptions remain unresolved.',
  });
  add(
    'Deliver',
    'Patch and report',
    PackageCheck,
    'Configure the final output to include a Git patch and evidence.',
    { type: 'output', patch: true },
  );
  add('Deliver', 'Report only', FileJson, 'Configure the final output for analysis without a patch.', {
    type: 'output',
    patch: false,
  });
  for (const agent of config.agents)
    add(
      'Reuse',
      agent.name,
      Bot,
      (agent.access === 'workspace-write' ? 'Writer' : 'Read only') + ' · ' + agent.prompt,
      { type: 'agent', agentId: agent.id, instructions: '', review: false },
    );
  for (const f of config.factories) {
    if (f.projectId !== factory.projectId || f.source !== factory.source) continue;
    for (const n of allNodes(f)) {
      if (n.needsProjectRule) continue;
      if (n.type === 'condition' && n.target === 'changes')
        add('Reuse', n.name, GitBranch, 'Copy changed paths from ' + f.name + '.', {
          type: 'condition', target: 'changes', operator: 'changed', path: n.path, previewBranch: n.previewBranch,
        });
      if (n.type === 'scenario')
        add(
          'Reuse',
          n.name,
          ClipboardCheck,
          'Copy ' + n.assertions.length + ' assertion(s) from ' + f.name + '.',
          { type: 'scenario', assertions: copy(n.assertions) },
        );
      if (
        n.type === 'check' &&
        n.checks.includes('command') &&
        (!factory.source || !n.checks.includes('scenario'))
      )
        add('Reuse', n.name, TerminalSquare, 'Copy checks from ' + f.name + ' · ' + n.argv.join(' '), {
          type: 'check',
          checks: [...n.checks],
          argv: [...n.argv],
        });
    }
  }
  return options;
}
const categories = ['All', 'Plan', 'Build', 'Verify', 'Flow', 'Deliver', 'Reuse'];
function NodeLibrary({ config, factory, close, choose }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState('All');
  const options = useMemo(() => library(config, factory), [config, factory]);
  const terms = search.toLowerCase().trim().split(/\s+/);
  const visible = options.filter((item) => {
    if (filter !== 'All' && item.group !== filter) return false;
    const aliases = {
      'Documentation writer': 'readme docs',
      'Conditional branch': 'if else yes no split switch',
      'Human approval': 'operator manual review sign off',
      'Frontend developer': 'ui ux client',
      'Backend developer': 'api service',
      'Project command': 'custom tests verification',
      'Acceptance scenario': 'external assertions holdout contract',
      'Requirements analyst': 'spec specification scope intake',
    };
    const words = [
      item.group,
      item.name,
      item.summary,
      item.settings.type,
      aliases[item.name],
      item.settings.type === 'agent' ? 'Codex agent' : '',
      item.settings.type === 'scenario' ? 'assertion test files' : '',
      item.profile?.prompt,
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((word) => words.includes(word));
  });
  return (
    <Dialog
      title="Node library"
      subtitle="Choose a scoped role, automated check or control for this workflow."
      close={close}
      wide
    >
      <div className="library-toolbar">
        <div className="library-search">
          <Search size={16} />
          <input
            type="search"
            autoFocus
            aria-label="Search nodes"
            placeholder="Search roles, checks, commands…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && visible.length === 1) {
                e.preventDefault();
                choose(visible[0]);
              }
            }}
          />
        </div>
        <div className="library-categories" role="group" aria-label="Filter nodes">
          {categories.map((group) => (
            <button type="button" key={group} aria-pressed={group === filter} onClick={() => setFilter(group)}>
              {group}
            </button>
          ))}
        </div>
      </div>
      <div className="library-list" aria-label="Available nodes" key={filter + ':' + search}>
        {!visible.length && (
          <div className="library-empty">
            <ScanSearch size={26} />
            <b>No matching nodes</b>
            <button
              type="button"
              onClick={() => {
                setFilter('All');
                setSearch('');
              }}
            >
              Clear filters
            </button>
          </div>
        )}
        {categories.slice(1).map((group) => {
          const items = visible.filter((o) => o.group === group);
          if (!items.length) return null;
          return (
            <section key={group} data-category={group}>
              <h4>
                {group === 'Reuse' ? 'Reuse agents and saved checks' : group} <span>{items.length}</span>
              </h4>
              <div className="library-grid">
                {items.map(({ icon: Icon, name, settings, summary, profile }, index) => (
                  <button
                    type="button"
                    key={index}
                    onClick={() => choose(items[index])}
                    title={name + ' — ' + summary}
                  >
                    <i>
                      <Icon size={18} />
                    </i>
                    <span>
                      <b>{name}</b>
                      <small>{summary}</small>
                      <em>
                        {profile
                          ? profile.access === 'workspace-write'
                            ? 'Codex · Write'
                            : 'Codex · Read only'
                          : settings.type === 'output'
                            ? 'Edit final output'
                            : types[settings.type]}
                      </em>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}

function RuleFields({ rule, set, condition = false }) {
  const diff = condition ? rule.target === 'changes' : Object.hasOwn(diffAssertions, rule.operator);
  const isFile = !diff && (!condition || rule.target === 'file');
  const needsText = ['includes', 'excludes'].includes(rule.operator);
  const json = !condition && Object.hasOwn(jsonAssertions, rule.operator);
  const comparisons = condition ? operations : { ...operations, ...jsonAssertions, ...diffAssertions };
  function selectRule(operator, target = rule.target) {
    const next = { ...rule, operator };
    if (condition) next.target = target;
    if (target !== 'inputs') delete next.contextIds;
    if (condition && !['file', 'changes'].includes(target)) delete next.path;
    else if (diff !== (operator === 'changed' || Object.hasOwn(diffAssertions, operator))) next.path = '';
    if (!condition && Object.hasOwn(jsonAssertions, operator)) {
      next.pointer = json ? rule.pointer : '';
      next.value = operator === 'jsonType' ? 'object' : '';
    } else {
      delete next.pointer;
      delete next.failureHint;
      if (!needsText || !['includes', 'excludes'].includes(operator)) delete next.value;
    }
    set(next);
  }
  return (
    <>
      {condition && (
        <Field label="Evaluate">
          <select
            value={rule.target}
            onChange={(e) => {
              const target = e.target.value;
              selectRule(target === 'docs' ? 'docs' : target === 'changes' ? 'changed'
                : needsText ? rule.operator : 'includes', target);
            }}
          >
            {Object.entries(targets).map(([key, name]) => (
              <option value={key} key={key}>
                {name}
              </option>
            ))}
          </select>
        </Field>
      )}
      {condition && rule.target === 'docs' ? (
        <Info>
          Yes only for a non-empty change where every added, modified or deleted path ends in .md, .markdown, .rst
          or .adoc. Use full checks if your project executes documentation.
        </Info>
      ) : condition && diff ? null : (
        <div className={isFile ? 'cols' : ''}>
          {isFile && (
            <Field label="Relative file path">
              <input required maxLength={500} placeholder="src/index.js" {...field(rule, set, 'path')} />
            </Field>
          )}
          <Field label="Comparison">
            <select value={rule.operator} onChange={e => selectRule(e.target.value)}>
              {Object.entries(comparisons)
                .filter(([key]) => !condition || isFile || ['includes', 'excludes'].includes(key))
                .map(([key, name]) => (
                  <option key={key} value={key}>
                    {name}
                  </option>
                ))}
            </select>
          </Field>
        </div>
      )}
      {diff && (
        <Field label="Git paths · one per line"
          hint="Exact file or subtree ending in /. Case sensitive, no globs. Up to 32 lines.">
          <textarea required rows={3} maxLength={4096} placeholder={'src/\nREADME.md'} {...field(rule, set, 'path')} />
          <small>
            Place after the writer. Includes additions, deletions and both sides of renames.{' '}
            {condition ? 'Any match routes Yes; otherwise No. Wire both branches manually.'
              : rule.operator === 'within' ? 'Every change must match. An empty diff fails.'
              : 'Any match blocks. An empty diff passes.'}
          </small>
        </Field>
      )}
      {json && (
        <>
          <Field label="JSON Pointer" hint="Blank selects the root. Use /items/0/ready, ~1 for / and ~0 for ~.">
            <input maxLength={500} placeholder="/items/0/ready" {...field(rule, set, 'pointer')} />
          </Field>
          {rule.operator === 'jsonType' ? (
            <Field label="Expected JSON type">
              <select {...field(rule, set, 'value')}>
                {jsonTypes.map(type => <option key={type}>{type}</option>)}
              </select>
            </Field>
          ) : (
            <Field label="JSON scalar literal" hint={'Use false, 42, null or a quoted string like "false".'}>
              <textarea required rows={2} maxLength={2000} {...field(rule, set, 'value')} />
            </Field>
          )}
          <Field label="Failure hint · optional" hint="Shared with the writer and report on failure. Keep it non-sensitive.">
            <input maxLength={160} placeholder="Check the readiness flag after processing each item." {...field(rule, set, 'failureHint')} />
          </Field>
        </>
      )}
      {needsText && (
        <Field label="Exact text" hint="Case sensitive. Line endings are normalized.">
          <textarea
            rows={2}
            required
            maxLength={2000}
            placeholder="Expected phrase or code…"
            {...field(rule, set, 'value')}
          />
        </Field>
      )}
    </>
  );
}
function ScenarioEditor({ n, set }) {
  const update = (index, rule) =>
    set({ ...n, assertions: n.assertions.map((item, i) => (i === index ? rule : item)) });
  return (
    <>
      <Info>
        All assertions must pass. These checks are stored in the factory, not in the writer’s workspace. Reuse this
        suite from the node library after saving.
      </Info>
      {n.assertions.map((rule, index) => (
        <div className="assertion-rule" key={index}>
          <div className="row">
            <b>Assertion {index + 1}</b>
            <span className="spacer" />
            <IconButton
              label={'Remove assertion ' + (index + 1)}
              icon={Trash2}
              disabled={n.assertions.length === 1}
              onClick={() => set({ ...n, assertions: n.assertions.filter((_, i) => i !== index) })}
            />
          </div>
          <RuleFields rule={rule} set={(next) => update(index, next)} />
        </div>
      ))}
      <button
        type="button"
        disabled={n.assertions.length >= 20}
        onClick={() => set({ ...n, assertions: [...n.assertions, { path: '', operator: 'exists' }] })}
      >
        <Plus /> Add assertion
      </button>
      {n.assertions.some(rule => !Object.hasOwn(diffAssertions, rule.operator)) && (
        <small>
          File comparisons require regular workspace files, not folders or links. Text and JSON checks require
          an existing UTF-8 file up to 1 MiB.
        </small>
      )}
    </>
  );
}
function ConditionEditor({ n, set }) {
  return (
    <>
      <RuleFields rule={n} set={set} condition />
      {n.target === 'inputs' && (
        <small>
          Matches earlier result text, up to 3,200 characters per result. Choose sources in Routing, context &amp;
          output.
        </small>
      )}
      {['file', 'inputs', 'docs', 'changes'].includes(n.target) && (
        <Field
          label="Simulated preview result"
          hint="Preview won’t read project files or run workers. Live runs evaluate the actual condition."
        >
          <select value={n.previewBranch ?? 'yes'} onChange={(e) => set({ ...n, previewBranch: e.target.value })}>
            <option value="yes">Yes</option>
            <option value="no">No</option>
          </select>
        </Field>
      )}
      <Info>
        Set outgoing routes to <b>Yes</b> and <b>No</b> on the canvas. A Success route runs for either answer. Use
        Any when the paths merge.
      </Info>
    </>
  );
}
function NodeRouting({ n, set, available, writers, repairsEnabled, count }) {
  const canRepair = ['check', 'scenario'].includes(n.type) || (n.type === 'agent' && n.review);
  const context = n.type === 'agent' || (n.type === 'condition' && n.target === 'inputs');
  return (
    <details className="node-routing">
      <summary>
        Routing, context &amp; output{' '}
        {n.contextIds !== undefined || n.repairTo || n.outputName || n.join === 'any' ? '· Custom' : ''}
      </summary>
      <div className="node-settings">
        {n.type !== 'input' && (
          <Field
            label="Incoming connections"
            hint={
              count + ' incoming route(s) in the current design. Both modes wait for upstream branches to finish.'
            }
          >
            <select value={n.join || 'all'} onChange={(e) => set({ ...n, join: e.target.value })}>
              <option value="all">All sources must match</option>
              <option value="any">Any source can match</option>
            </select>
          </Field>
        )}
        {n.type !== 'output' && (
          <Field
            label="Output label"
            hint="Name this result for downstream context. Leave blank to use the node name."
          >
            <input maxLength={80} placeholder={n.name || 'Node result'} {...field(n, set, 'outputName')} />
          </Field>
        )}
        {context && (
          <>
            <Toggle
              label="Choose specific earlier results"
              value={Array.isArray(n.contextIds)}
              hint="When off, Foundry selects connected context automatically. The brief and acceptance criteria always go to Codex."
              set={(on) => {
                const next = { ...n };
                if (on) next.contextIds = [];
                else delete next.contextIds;
                set(next);
              }}
            />
            {n.contextIds && (
              <div className="context-sources">
                {available.length === 0 && (
                  <small>Connect an earlier result to this node to make it available.</small>
                )}
                {available.map((prev) => (
                  <Toggle
                    key={prev.id}
                    label={prev.outputName || prev.name}
                    value={n.contextIds.includes(prev.id)}
                    set={(use) =>
                      set({
                        ...n,
                        contextIds: use ? [...n.contextIds, prev.id] : n.contextIds.filter((id) => id !== prev.id),
                      })
                    }
                  />
                ))}
                {!n.contextIds.length && available.length > 0 && <small>No earlier results selected.</small>}
              </div>
            )}
          </>
        )}
        {canRepair && (
          <Field
            label="Repair target"
            hint={
              repairsEnabled
                ? 'Select an earlier writer to receive feedback from a failed verification.'
                : 'Repairs are disabled in Factory settings.'
            }
          >
            <select value={n.repairTo || ''} onChange={(e) => set({ ...n, repairTo: e.target.value })}>
              <option value="">Automatic · first node of previous layer must be a completed writer</option>
              {writers.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </Field>
        )}
      </div>
    </details>
  );
}

function layerAccepts(layer, node, agents) {
  if (!layer) return false;
  const others = layer.nodes.filter((x) => x.id !== node.id);
  if (!others.length) return true;
  const exclusive = (x) =>
    x.type === 'gate' || (x.type === 'agent' && byId(agents, x.agentId)?.access === 'workspace-write');
  return others.length < 4 && !exclusive(node) && !others.some(exclusive);
}
export function NodeForm({ config, factory, close, save, node, layerId }) {
  const [n, set] = useState(node);
  const [profile, setProfile] = useState(null);
  const [closeGap, setCloseGap] = useState(false);
  const insertion = factory.layers.find((l) => l.nodes[0]?.type === 'gate')?.id || factory.layers.at(-1).id;
  const original = node && factory.layers.find((l) => l.nodes.some((x) => x.id === node.id));
  const [dest, setDest] = useState(original?.id || layerId || 'new');
  const [newName, setNew] = useState(node?.name || 'Work');
  const [before, setBefore] = useState(insertion);
  const middle = factory.layers.slice(1, -1);
  function choose({ group, settings, profile: role }) {
    const worker = role ? { ...role, id: uid(), name: freshName(config.agents, role.name) } : null;
    const target =
      settings.type === 'output'
        ? { ...factory.layers.at(-1).nodes[0], ...settings }
        : { ...copy(settings), id: uid(), ...(worker ? { agentId: worker.id } : {}) };
    const available = worker ? [...config.agents, worker] : config.agents;
    const writer = middle.find((l) =>
      l.nodes.some((x) => x.type === 'agent' && byId(available, x.agentId)?.access === 'workspace-write'),
    );
    const verification = middle.find((l) => l.nodes.some((x) => x.type === 'check' || x.review));
    const requested = byId(middle, layerId) || middle.find((l) => !l.nodes.length);
    const selected = layerAccepts(requested, target, available) ? requested : null;
    const diffNode = target.target === 'changes' ||
      target.assertions?.some(rule => Object.hasOwn(diffAssertions, rule.operator));
    const lastWriter = diffNode && factory.layers.findLastIndex(layer =>
      layer.nodes.some(item => item.type === 'agent' && byId(available, item.agentId)?.access === 'workspace-write'),
    );
    const where =
      diffNode
        ? lastWriter >= 0 ? factory.layers[lastWriter + 1]?.id : insertion
        : group === 'Plan'
        ? factory.layers[1]?.id
        : target.name === 'Plan sign-off' || target.type === 'condition'
          ? writer?.id
          : byId(available, target.agentId)?.access === 'workspace-write'
            ? verification?.id
            : null;
    setDest(settings.type === 'output' ? factory.layers.at(-1).id : selected?.id || 'new');
    setNew(settings.name.slice(0, 60));
    setBefore(where || (requested && !selected ? requested.id : insertion));
    setProfile(worker);
    set(target);
  }
  if (!n) return <NodeLibrary config={config} factory={factory} close={close} choose={choose} />;
  const agents = profile ? [profile, ...config.agents] : config.agents;
  const a = byId(agents, n.agentId);
  const old = original || (n.type === 'output' ? factory.layers.at(-1) : null);
  const end = ['input', 'output'].includes(n.type);
  const moving = old && dest !== old.id;
  function editedFactory(remove = false) {
    const f = copy(factory);
    const saved = copy(n);
    delete saved.needsProjectRule;
    saved.name = saved.name.trim();
    if (saved.type === 'check') {
      if (saved.checks.includes('command'))
        saved.argv = (saved.argv || ['node', '--test']).filter((x) => x.trim());
      else delete saved.argv;
    }
    if (saved.type === 'agent' && !saved.review) delete saved.repairTo;
    if (saved.type === 'scenario') {
      for (const rule of saved.assertions) {
        if (Object.hasOwn(jsonAssertions, rule.operator)) continue;
        delete rule.pointer;
        if (!['includes', 'excludes'].includes(rule.operator)) delete rule.value;
      }
    }
    if (saved.type === 'condition') {
      if (!['file', 'changes'].includes(saved.target)) delete saved.path;
      if (!['includes', 'excludes'].includes(saved.operator)) delete saved.value;
      if (saved.target !== 'inputs') delete saved.contextIds;
    }
    const source = old && byId(f.layers, old.id);
    if (source && (remove || moving)) {
      source.nodes = source.nodes.filter((x) => x.id !== saved.id);
      delete saved.position;
    }
    if (!remove) {
      if (dest === 'new')
        f.layers.splice(
          f.layers.findIndex((l) => l.id === before),
          0,
          { id: uid(), name: newName.trim(), nodes: [saved] },
        );
      else if (source && !moving) source.nodes[source.nodes.findIndex((x) => x.id === saved.id)] = saved;
      else byId(f.layers, dest).nodes.push(saved);
    }
    if (source && !source.nodes.length && closeGap) f.layers = f.layers.filter((l) => l.id !== source.id);
    return f;
  }
  const edited = editedFactory();
  const index = edited.layers.findIndex((l) => l.nodes.some((x) => x.id === n.id));
  const earlier = edited.layers.slice(0, index).flatMap((l) => l.nodes);
  const repairsEnabled = factory.repair !== false && (factory.maxRepairs ?? 1) > 0;
  const writers = earlier.filter(
    (item) => item.type === 'agent' && byId(config.agents, item.agentId)?.access === 'workspace-write',
  );
  const upstream = new Set(ancestorIds(edited, n.id));
  const available = earlier.filter((x) => upstream.has(x.id));
  const incoming = edgesFor(edited).filter((e) => e.to === n.id);
  function submit(remove = false) {
    const next = copy(config);
    if (!remove && profile && n.agentId === profile.id) next.agents.push(profile);
    const f = editedFactory(remove);
    if (remove || moving || (node && node.agentId !== n.agentId)) pruneReferences(f, next.agents);
    if (!remove && n.contextIds) {
      const current = byId(allNodes(f), n.id);
      if (current?.contextIds) current.contextIds = current.contextIds.filter((id) => upstream.has(id));
    }
    next.factories[next.factories.findIndex((v) => v.id === f.id)] = f;
    return save(next);
  }
  function changeAgent(id) {
    const target = { ...n, agentId: id, review: false };
    set(target);
    if (dest !== 'new' && !layerAccepts(byId(middle, dest), target, agents)) setDest('new');
  }
  return (
    <Dialog
      wide
      title={node ? 'Configure node' : n.type === 'output' ? 'Configure delivery' : 'Add node'}
      subtitle={node ? original?.name + '  /  ' + types[n.type] : types[n.type] + '  /  ' + factory.name}
      close={close}
      onSave={() => submit()}
      saveLabel={old ? 'Save changes' : 'Add node'}
      onDelete={node && !end ? () => submit(true) : null}
      extra={
        !node ? (
          <button type="button" className="ghost" onClick={() => set(null)}>
            <ArrowLeft />
            Library
          </button>
        ) : null
      }
    >
      {n.needsProjectRule && <Info>Set this rule for the current project before running.
        The previous project’s rule was saved separately.</Info>}
      {n.type === 'output' && !node && (
        <Info>This preset updates the final output. It won’t add a second delivery node.</Info>
      )}
      <div className={end ? '' : 'cols'}>
        <Field label="Node name">
          <input required maxLength={60} placeholder={types[n.type] + ' name'} {...field(n, set, 'name')} />
        </Field>
        {!end && (
          <Field label="Layer">
            <select value={dest} onChange={(e) => setDest(e.target.value)}>
              {middle.map((l) => (
                <option key={l.id} value={l.id} disabled={!layerAccepts(l, n, agents)}>
                  {l.name} ({l.nodes.length}){!layerAccepts(l, n, agents) ? ' · unavailable' : ''}
                </option>
              ))}
              <option value="new">+ New layer</option>
            </select>
          </Field>
        )}
      </div>
      {dest === 'new' && (
        <div className="cols">
          <Field label="New layer name">
            <input required maxLength={60} value={newName} onChange={(e) => setNew(e.target.value)} />
          </Field>
          <Field label="Place before">
            <select value={before} onChange={(e) => setBefore(e.target.value)}>
              {factory.layers.slice(1).map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
      )}
      {factory.edges && !end && (!node || moving) && (
        <small className="amber">
          Manual routing is active. Connect this node on the canvas after saving. Moves drop connections that would
          run backwards.
        </small>
      )}
      {n.type === 'input' && <Brief value={n} set={set} />}
      {n.type === 'scenario' && <ScenarioEditor n={n} set={set} />}
      {n.type === 'condition' && <ConditionEditor n={n} set={set} />}
      {n.type === 'agent' && (
        <>
          <Field
            label="Assigned agent"
            hint={
              profile && a === profile
                ? 'Saving creates this independent profile in Agents. Your global Codex settings stay unchanged.'
                : 'Edit reusable profiles in Agents.'
            }
          >
            <select value={n.agentId} onChange={(e) => changeAgent(e.target.value)}>
              {agents.map((o) => (
                <option value={o.id} key={o.id}>
                  {o === profile ? 'New · ' : ''}
                  {o.name} · {o.access}
                </option>
              ))}
            </select>
          </Field>
          {a && (
            <div className="agent-preview">
              <Sprite id={a.icon} size={58} />
              <div>
                <b>
                  {a.model || 'Codex default'} · {a.timeout}s
                </b>
                <small>{a.prompt}</small>
              </div>
            </div>
          )}
          <Field label="Extra instructions for this node">
            <textarea
              rows={3}
              maxLength={6000}
              placeholder="Optional context or constraints…"
              {...field(n, set, 'instructions')}
            />
          </Field>
          {a?.access === 'read-only' ? (
            <Toggle
              value={n.review}
              set={(review) => set({ ...n, review })}
              label="Require a passing review"
              hint="Stop on missing verdict; request a repair on REVISE if eligible."
            />
          ) : (
            <Info>Writers run in their own layer and edit the run copy, not the source checkout.</Info>
          )}
        </>
      )}
      {n.type === 'check' && (
        <div className="list checks">
          {Object.entries(checks)
            .filter(([key]) => key !== 'scenario' || !factory.source)
            .map(([key, [title, detail]]) => (
              <Toggle
                key={key}
                label={title}
                hint={detail}
                value={n.checks.includes(key)}
                set={(value) =>
                  set({ ...n, checks: value ? [...n.checks, key] : n.checks.filter((c) => c !== key) })
                }
              />
            ))}
        </div>
      )}
      {n.type === 'check' && n.checks.includes('command') && (
        <>
          <Field label="Executable">
            <select value={n.argv?.[0] || 'node'} onChange={(e) => set({ ...n, argv: [e.target.value] })}>
              {programs.map((p) => (
                <option key={p}>{p}</option>
              ))}
            </select>
          </Field>
          <Field
            label="Arguments · one per line"
            hint="No shell or quoting. For example, choose python and enter -m and unittest on separate lines. Do not put secrets here."
          >
            <textarea
              rows={3}
              value={n.argv ? n.argv.slice(1).join('\n') : '--test'}
              onChange={(e) => set({ ...n, argv: [n.argv?.[0] || 'node', ...e.target.value.split('\n')] })}
            />
          </Field>
          <small>
            Requires a compatible Windows Codex CLI and a locally installed tool. Runs for up to two minutes
            without writing to the workspace. Commands requiring installs, builds or cache writes may fail.
          </small>
        </>
      )}
      {n.type === 'gate' && (
        <Field label="Approval instructions" hint="The factory waits for a decision here. Rejection ends the run.">
          <textarea required rows={5} {...field(n, set, 'instructions')} />
        </Field>
      )}
      {n.type === 'output' && (
        <>
          <Field
            label="Filename prefix"
            hint="The local JSON report includes the brief and results from each step."
          >
            <input required maxLength={60} {...field(n, set, 'filename')} />
          </Field>
          <Toggle
            value={n.patch}
            set={(patch) => set({ ...n, patch })}
            label="Include Git patch"
            hint="Export any changes as a downloadable .patch file. No push or deployment."
          />
        </>
      )}

      {n.type === 'scenario' && repairsEnabled &&
        !n.repairTo && writers.length > 0 && !writers.includes(edited.layers[index - 1]?.nodes[0]) && (
          <Info>
            Automatic repair can’t reach an earlier writer across layers. Choose one under Routing → Repair target.
          </Info>
        )}
      <NodeRouting
        n={n}
        set={set}
        available={available}
        writers={writers}
        repairsEnabled={repairsEnabled}
        count={incoming.length}
      />
      {node && !end && old?.nodes.length === 1 && (
        <Toggle
          value={closeGap}
          set={setCloseGap}
          label="Remove this layer if it becomes empty"
          hint="Moving or removing this node can leave an empty layer. Invalidated routes and context selections are dropped."
        />
      )}
    </Dialog>
  );
}
function Brief({ value, set, required }) {
  return (
    <>
      <Field label="Task brief">
        <textarea
          rows={3}
          required={required}
          maxLength={12000}
          placeholder="What should change?"
          {...field(value, set, 'brief')}
        />
      </Field>
      <Field label="Acceptance criteria">
        <textarea
          rows={4}
          required={required}
          maxLength={8000}
          placeholder="What must be true when this is done?"
          {...field(value, set, 'criteria')}
        />
      </Field>
    </>
  );
}
export function RunForm({
  factory,
  start,
  close,
  cli,
  config,
  prior,
  enqueue,
  queueRunning,
  queueOnly = false,
  save,
}) {
  const task = factory.layers[0].nodes[0];
  const [value, set] = useState(() => ({
    brief: prior?.brief ?? task.brief,
    criteria: prior?.criteria ?? task.criteria,
  }));
  const [selection, select] = useState(queueOnly ? 'queue' : 'now');
  const [date, setDate] = useState('');
  const [report, setReport] = useState(null);
  const queued = selection !== 'now';
  const preview = selection === 'preview';
  const nodes = allNodes(factory),
    hasAgents = nodes.some((n) => n.type === 'agent');
  const commands = nodes.filter((n) => n.type === 'check' && n.checks.includes('command'));
  const missing = !preview && (hasAgents || commands.length > 0) && !cli.available;
  const lastWriter = nodes.findLastIndex(
    (n) => n.type === 'agent' && byId(config.agents, n.agentId)?.access === 'workspace-write',
  );
  const gate = nodes.findLastIndex((n) => n.type === 'gate');
  async function applyChecks(updated) {
    const next = copy(config);
    Object.assign(byId(next.factories, factory.id), appliedChecks(updated));
    await save(next);
  }
  function launch() {
    const data = { brief: value.brief.trim(), criteria: value.criteria.trim() };
    if (!preview && report?.ok && report.revision) {
      data.sourceRevision = report.revision;
      data.baselineId = report.baselineId;
    }
    if (!queued) return start('live', data);
    if (date) {
      const when = new Date(date);
      if (!Number.isFinite(when.getTime()) || when.getTime() <= Date.now())
        throw new Error('Choose a future local time, or clear the schedule to queue now.');
      data.notBefore = when.toISOString();
    }
    return enqueue({ ...data, dispatchIfRunning: queueRunning, mode: preview ? 'preview' : 'live' });
  }
  return (
    <Dialog
      title={queueOnly ? 'Queue task' : 'Run factory'}
      wide
      close={close}
      subtitle={factory.name + '  ·  ' + factory.layers.length + ' layers  ·  ' + nodes.length + ' nodes'}
      onSave={launch}
      disabled={missing || (!preview && ((!!report && !report.ok) ||
        (!!factory.verification && (!report?.baselineId || report.baseline?.status !== 'passed'))))}
      saveLabel={
        queued ? (
          <>
            <ListPlus />
            {preview ? 'Queue preview' : 'Queue live run'}
          </>
        ) : (
          <>
            <Play fill="currentColor" />
            Start live run
          </>
        )
      }
    >
      {enqueue && (
        <div className="run-selector" role="group" aria-label="Run mode">
          {[
            ...(!queueOnly ? [['now', 'Run now']] : []),
            ['queue', 'Queue live run'],
            ['preview', 'Queue preview'],
          ].map(([id, label]) => (
            <button key={id} type="button" aria-pressed={selection === id} onClick={() => select(id)}>
              {label}
            </button>
          ))}
        </div>
      )}
      {queued && (
        <Field
          label="Not before · local time"
          hint="Optional. Leave blank for the next available slot. Foundry must be running when the task is due."
        >
          <input type="datetime-local" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
      )}
      {queued && queueRunning && (
        <Info>
          The queue is running. This {preview ? 'preview' : 'live job'} will start automatically when eligible.
          Pause the queue first if you want to review it later.
        </Info>
      )}
      <div className="note row">
        <FolderGit2 />
        {factory.source
          ? [factory.projectName, factory.source, factory.ref || 'HEAD'].filter(Boolean).join(' · ')
          : 'Shipping calculator · Bundled example'}
      </div>
      {preview ? (
        <Info>
          Simulates routing and approval decisions only. No project reads, checks, model calls or deliverables.
        </Info>
      ) : (
        <>
        {factory.verification && <Info>Run a passing project baseline before starting. Scan the snapshot to review the commands.</Info>}
        <Preflight
          factory={factory}
          onResult={setReport}
          onApply={save && !queueOnly ? applyChecks : undefined}
          applyLabel="Save suggested checks & close"
        />
        </>
      )}
      <Brief value={value} set={set} required />
      {!preview && (
        <>
          {commands.length > 0 && (
            <div className="list">
              <h4>Project commands · read only</h4>
              {commands.map((n) => (
                <pre key={n.id}>{n.name + ': ' + JSON.stringify(n.argv)}</pre>
              ))}
            </div>
          )}
          <Info>
            Live runs use a fresh {factory.source ? 'copy of the selected commit' : 'example workspace'}.
            {hasAgents ? ' Codex uses your local sign-in and may consume account usage.' : ''}
            {factory.tokenBudget > 0
              ? ' Token budget: ' + factory.tokenBudget.toLocaleString() + ' · Review reserve: ' +
                (factory.reviewReserve || 0) + '. Interrupts at model response boundaries, not a hard billing cap.'
              : ''}{' '}
            Use trusted projects and instructions only. Tests run locally, not in a VM. Nothing is pushed or
            deployed.
          </Info>
          {nodes.some((n) => n.checks?.includes('scenario')) &&
            value.brief !== example.layers[0].nodes[0].brief && (
              <small className="amber">
                The shipping scenario still requires free standard shipping at $50. Remove that check if the task
                has different criteria.
              </small>
            )}
          {gate < 0 ? (
            <strong className="amber">No human approval is configured for this workflow.</strong>
          ) : (
            gate < lastWriter && (
              <strong className="amber">
                A writer follows the last approval.{' '}
                {factory.requireApproval
                  ? 'Delivery will be blocked without a later approval.'
                  : 'Its changes will not wait for review.'}
              </strong>
            )
          )}
          <Problem message={missing ? cli.error : null} />
        </>
      )}
    </Dialog>
  );
}
