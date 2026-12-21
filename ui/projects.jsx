import { useState } from 'react';
import {
  ArrowUpRight, BookOpen, Factory, FlaskConical, FolderGit2, GitBranch, Layers,
  Link2, Pencil, Plus, ShieldCheck, Trash2, Unlink2,
} from 'lucide-react';
import { putProject, removeProject, switchProject } from '../shared/projects.mjs';
import { Dialog, Field, IconButton, Info, Toggle, field } from './common.jsx';
import { ProjectSettings } from './project-settings.jsx';
import './projects.css';

const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

export function Source({ project }) {
  if (!project?.source) return <small className="profile-root">Shipping calculator · Bundled example</small>;
  return (
    <div className="profile-root">
      <code>{project.source}</code>
      <span><GitBranch size={13} /><code>{project.ref || 'HEAD'}</code></span>
    </div>
  );
}

export function ProfileFacts({ project }) {
  const { scope, verification, guards = [], lessons = [], fullVerification } = project;
  const checks = fullVerification ? 'Foundry full verification' : !verification ? 'Workflow checks only'
    : (verification.kind === 'dotnet' ? '.NET' : 'Node.js') + (verification.runtime ? ' + runtime' : '');
  return (
    <div className="profile-facts">
      <span><Layers size={15} />{scope?.length ? count(scope.length, 'path') : 'Entire commit'}</span>
      <span><FlaskConical size={15} />{checks}</span>
      <span><ShieldCheck size={15} />{count(guards.length, 'rule')}</span>
      <span><BookOpen size={15} />{count(lessons.length, 'lesson')}</span>
    </div>
  );
}

function ProjectEditor({ config, project, close, save }) {
  const [draft, setDraft] = useState(() => project || { id: crypto.randomUUID(), name: '', source: '', ref: '' });
  const attached = project ? config.factories.filter(f => f.projectId === project.id) : [];
  const lessons = draft.lessons || [];
  const setLessons = items => setDraft({ ...draft, lessons: items });
  const submit = () => {
    const next = { ...draft, name: draft.name.trim(), lessons: lessons.map(s => s.trim()).filter(Boolean) };
    if (!project) next.source = draft.source.trim();
    if (!draft.fullVerification) next.ref = (draft.ref || '').trim();
    return save(putProject(config, next));
  };
  return (
    <Dialog
      wide title={project ? 'Edit project' : 'New project'}
      subtitle="Factories share this profile. Each keeps its own workflow and node settings."
      close={close} onSave={submit} saveLabel={project ? 'Save changes' : 'Create project'}
      onDelete={project && !attached.length ? () => save(removeProject(config, project.id)) : undefined}
      deleteLabel="Remove project"
    >
      <Field label="Project name">
        <input required maxLength={60} placeholder="Customer portal" {...field(draft, setDraft, 'name')} />
      </Field>
      {draft.fullVerification ? (
        <Info>
          <b>Foundry full verification</b> · This checkout and its required checks are managed by Foundry.
          <Source project={draft} />
        </Info>
      ) : (
        <>
          <div className="cols factory-source">
            <Field label="Absolute repository path">
              <input required readOnly={!!project} maxLength={1024} spellCheck={false}
                placeholder="C:\Code\customer-portal" {...field(draft, setDraft, 'source')} />
            </Field>
            <Field label="Branch, tag or commit">
              <input maxLength={256} placeholder="HEAD" spellCheck={false} {...field(draft, setDraft, 'ref')} />
            </Field>
          </div>
          <small>{project ? 'To use another repository, create a new project.'
            : 'Use a trusted local Git root. Runs use committed files only. Select subfolders in Snapshot scope.'}</small>
          <ProjectSettings factory={draft} onChange={updated => {
            // Approval belongs to the workflow and is enforced when the profile is applied.
            delete updated.requireApproval;
            setDraft(updated);
          }} />
        </>
      )}
      <details>
        <summary>Shared lessons · {lessons.length} of 12</summary>
        <div className="list">
          <small>Future agent prompts for this project include these lessons. Keep secrets out.</small>
          {lessons.map((lesson, i) => (
            <div className="row" key={i}>
              <textarea aria-label={'Lesson ' + (i + 1)} rows={2} maxLength={1800} value={lesson}
                onChange={e => setLessons(lessons.map((s, j) => i === j ? e.target.value : s))} />
              <IconButton icon={Trash2} label={'Remove lesson ' + (i + 1)}
                onClick={() => setLessons(lessons.filter((_, j) => i !== j))} />
            </div>
          ))}
          {lessons.length < 12 && <button type="button" onClick={() => setLessons([...lessons, ''])}>
            <Plus /> Add lesson
          </button>}
        </div>
      </details>
      {!!attached.length && (
        <Info>
          <b>Applies to:</b> {attached.map(f => f.name).join(', ')}. Active and queued runs keep their settings.
          Detach all factories before removing this project.
        </Info>
      )}
      {project && !attached.length && (
        <small>Removing this profile discards its saved settings, not the repository or run history.</small>
      )}
    </Dialog>
  );
}

function Attachment({ config, project, detach, close, save }) {
  const [selected, setSelected] = useState([]);
  const [confirmed, setConfirmed] = useState(false);
  const candidates = detach ? [detach] : config.factories.filter(f => f.projectId !== project.id);
  const moving = detach ? candidates : candidates.filter(f => selected.includes(f.id));
  const submit = () => {
    let next = config;
    for (const factory of moving) {
      try {
        next = switchProject(next, factory.id, detach ? '' : project.id);
      } catch (e) {
        throw new Error(factory.name + ': ' + e.message);
      }
    }
    return save(next);
  };
  return (
    <Dialog
      title={detach ? 'Detach factory' : 'Attach factories'} close={close}
      subtitle={detach ? 'Move this factory back to the bundled example.' : 'Each factory works on one project at a time.'}
      onSave={submit} disabled={!moving.length || !confirmed}
      saveLabel={detach ? 'Detach factory' : moving.length > 1 ? 'Attach ' + moving.length + ' factories' : 'Attach factory'}
    >
      <div className="profile-choices">
        {candidates.map(f => (
          <label key={f.id}>
            {!detach && <input type="checkbox" checked={selected.includes(f.id)}
              onChange={e => {
                setSelected(e.target.checked ? [...selected, f.id] : selected.filter(id => id !== f.id));
                setConfirmed(false);
              }} />}
            <div>
              <b>{f.name}</b>{f.projectName && <small> · {f.projectName}</small>}
              <Source project={f} />
            </div>
          </label>
        ))}
      </div>
      <Info>
        <b>Destination{!detach && ' · ' + project.name}</b>
        <Source project={detach ? null : project} />
        {!detach && <ProfileFacts project={project} />}
      </Info>
      <p>On first use, the task, custom checks and prompts reset. Returning to a project restores compatible
        settings for that factory. Review the workflow before starting a run.</p>
      <Toggle label="I’ve checked the destination for this change." value={confirmed} set={setConfirmed} />
    </Dialog>
  );
}

export function Projects({ config, save, select }) {
  const [modal, setModal] = useState(null);
  const projects = config.projects || [];
  const open = (component, project, detach) => setModal({ component, project, detach, config });
  const close = () => setModal(current => current === modal ? null : current);
  return (
    <main className="page">
      <div className="inner">
        <header>
          <div>
            <h1>Projects</h1>
            <p>Share a repository, verification settings and lessons across factories. Each keeps its own workflow.</p>
          </div>
          <button className="primary" onClick={() => open(ProjectEditor)}><Plus /> New project</button>
        </header>
        {!projects.length && (
          <div className="profiles-empty">
            <FolderGit2 size={34} />
            <h3>No projects yet</h3>
            <p>Create a project with a local Git repository, then attach a factory to start working on it.</p>
          </div>
        )}
        {projects.map(project => {
          const attached = config.factories.filter(f => f.projectId === project.id);
          return (
            <article key={project.id} className="profile-card">
              <div className="profile-heading">
                <FolderGit2 size={23} />
                <div><h3>{project.name}</h3><Source project={project} /></div>
                <button onClick={() => open(ProjectEditor, project)}><Pencil /> Edit</button>
              </div>
              <ProfileFacts project={project} />
              <div className="profile-links">
                <div className="row">
                  <b>Factories · {attached.length}</b>
                  <span className="spacer" />
                  {attached.length < config.factories.length
                    ? <button onClick={() => open(Attachment, project)}><Link2 /> Attach factory</button>
                    : <small>All factories attached</small>}
                </div>
                {attached.map(f => (
                  <div className="row" key={f.id}>
                    <Factory size={16} />
                    <span>{f.name}</span>
                    <button className="ghost" onClick={() => select(f.id)}>Open <ArrowUpRight /></button>
                    <IconButton icon={Unlink2} label={'Detach ' + f.name} onClick={() => open(Attachment, project, f)} />
                  </div>
                ))}
              </div>
            </article>
          );
        })}
      </div>
      {modal && <modal.component {...modal} close={close} save={async next => {
        await save(next);
        close();
      }} />}
    </main>
  );
}
