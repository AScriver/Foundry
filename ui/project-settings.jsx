import { useState, useEffect } from 'react';
import { Layers, FlaskConical, ShieldCheck, Plus, Trash2 } from 'lucide-react';
import { Field, IconButton, Toggle } from './common.jsx';
import { RuntimeFields } from './runtime-checks.jsx';
import './project-settings.css';

const makeProfile = kind => kind === 'node'
  ? { kind, project: 'package.json', build: false, restore: false }
  : { kind, project: '', tests: '', restore: true, build: true };

function Section({ icon: Icon, title, badge, children }) {
  return (
    <details>
      <summary><Icon size={16} />{title}<span>{badge}</span></summary>
      <div className="project-options">{children}</div>
    </details>
  );
}

export function ProjectSettings({ factory, onChange }) {
  const {scope = [], guards = [], verification: profile} = factory;
  const paths = scope.join('\n');
  const [input, setInput] = useState(paths);
  useEffect(() => {
    if (paths !== input.split(/\r?\n/).filter(Boolean).join('\n')) setInput(paths);
  }, [paths]);
  const update = fields => {
    const next = {...factory, ...fields};
    for (const key of ['verification','scope','guards'])
      if (next[key] === undefined || next[key]?.length === 0) delete next[key];
    if (next.verification) next.requireApproval = true;
    onChange(next);
  };
  const edit = fields => update({verification: {...profile, ...fields}});
  const guard = (i, field, value) => update({
    guards: guards.map((g, j) => i === j ? {...g, [field]: value} : g)
  });
  return <div className="project-settings">
    <Section icon={Layers} title="Snapshot scope" badge={scope.length ? scope.length + ' paths' : 'Entire commit'}>
      <Field label="Include paths" hint="One Git path per line. End directories with /. Leave empty for the whole commit.">
        <textarea rows={4} spellCheck={false} maxLength={4096}
          placeholder={'Projects/WWW/\nProjects/Shared/\nDirectory.Build.props'}
          value={input} onChange={e => {
            const raw = e.target.value;
            setInput(raw);
            update({ scope: raw.split(/\r?\n/).filter(Boolean) });
          }} />
      </Field>
      <small>Keep the repository root above. Add every referenced project, test folder, manifest and build file needed.
        Paths stay relative to the root. The snapshot accepts up to 50,000 files and 512 MiB. Changes outside it are rejected.</small>
    </Section>
    <Section icon={FlaskConical} title="Project verification" badge={profile ? profile.kind === 'dotnet' ? '.NET' : 'Node.js' : 'Workflow checks only'}>
      <Field label="Build and test profile" hint="Adds a required baseline and a final check on the reviewed patch.">
        <select value={profile?.kind || ''} onChange={e => update({ verification: e.target.value ? makeProfile(e.target.value) : undefined })}>
          <option value="">Workflow checks only</option>
          <option value="dotnet">.NET · Restore, build and test</option>
          <option value="node">Node.js · Package and tests</option>
        </select>
      </Field>
      {profile && <>
        <div className={profile.kind === 'dotnet' ? 'cols' : ''}>
          <Field label={profile.kind === 'dotnet' ? 'Application project' : 'Package manifest'}>
            <input value={profile.project} required maxLength={500} placeholder={profile.kind === 'dotnet' ? 'Projects/WWW/Web.csproj' : 'package.json'}
              onChange={e => edit({project:e.target.value})} />
          </Field>
          {profile.kind === 'dotnet' && <Field label="Test project">
            <input value={profile.tests} required maxLength={500} placeholder="Tests/Web.Tests.csproj"
              onChange={e => edit({tests:e.target.value})} />
          </Field>}
        </div>
        {profile.kind === 'node' && <Toggle value={profile.restore} label="Install locked dependencies"
          set={restore => edit({restore})} hint="npm ci with lifecycle scripts disabled. Requires a lockfile." />}
        <Toggle value={profile.build} label={profile.kind === 'node' ? 'Run the package build script' : 'Build application before tests'}
          set={build => edit({build})} hint="A successful build never replaces a test. At least one test must pass." />
        <RuntimeFields kind={profile.kind} value={profile.runtime} onChange={runtime => edit({runtime})} />
        <small className="pf-warning">Trusted code only. These steps run outside the agent sandbox on a disposable host copy.
          A separate confirmation is required for the baseline and for each reviewed patch. Use isolated test services.</small>
      </>}
    </Section>
    <Section icon={ShieldCheck} title="Architecture rules" badge={guards.length ? guards.length + ' rules' : 'Optional'}>
      <small>Reject new lines containing a literal pattern. Existing lines are left alone. Point the developer to a supported alternative.</small>
      {guards.map((g,i) => <div className="project-guard" key={i}>
        <div className="cols">
          <Field label="File or directory">
            <input value={g.path} required maxLength={500} placeholder="src/views/" onChange={e => guard(i, 'path', e.target.value)} />
          </Field>
          <Field label="Forbidden text">
            <input value={g.forbid} required maxLength={500} placeholder="internal/pricing" onChange={e => guard(i, 'forbid', e.target.value)} />
          </Field>
        </div>
        <div className="project-hint">
          <Field label="Repair guidance">
            <input value={g.hint} required maxLength={240} placeholder="Call the pricing service instead." onChange={e => guard(i,'hint',e.target.value)} />
          </Field>
          <IconButton icon={Trash2} label={'Remove rule ' + (i + 1)} onClick={() => update({ guards: guards.filter((_,j) => i !== j) })} />
        </div>
      </div>)}
      <button type="button" disabled={guards.length >= 12} onClick={() => update({guards:[...guards,{path:'',forbid:'',hint:''}]})}>
        <Plus size={14}/> Add rule
      </button>
    </Section>
  </div>;
}
