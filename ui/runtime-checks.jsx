import { Plus, Trash2 } from 'lucide-react';
import { Field, IconButton, Toggle } from './common.jsx';
import { boundaryInputs } from '../shared/runtime-checks.mjs';
import './runtime-checks.css';

const check = () => ({ path: '/', status: 200 });
const number = event => event.target.value === '' ? '' : Number(event.target.value);

export function RuntimeFields({ value, onChange, kind }) {
  const patch = fields => onChange({ ...value, ...fields });
  const { checks, boundary, browser } = value || {};
  const dotnet = kind === 'dotnet';
  const update = (index, fields) => patch({
    checks: checks.map((item, i) => i === index ? { ...item, ...fields } : item),
  });
  const setBoundary = fields => patch({ boundary: { ...boundary, ...fields } });
  const setBrowser = fields => patch({ browser: { ...browser, ...fields } });

  return (
    <section className="runtime-fields" aria-label="Runtime verification">
      <Toggle label="Run the application after tests" value={!!value}
        set={on => onChange(on ? { entry: '', checks: [check()] } : undefined)}
        hint="Start a trusted app on a temporary local port. No production services or credentials." />
      {value && (
        <>
          <Field label={dotnet ? 'Built application DLL' : 'Server entry file'}
            hint={'From the Git root. ' + (dotnet
              ? 'The application receives --urls and the Testing environment.'
              : 'Listen on process.env.HOST and process.env.PORT.')}>
            <input value={value.entry} maxLength={400} onChange={e => patch({ entry: e.target.value })}
              placeholder={dotnet ? 'Web/bin/Debug/net8.0/Web.dll' : 'src/server.mjs'} />
          </Field>
          <div className="runtime-block">
            <b>HTTP checks</b>
            <small>GET only. The first path waits for startup. Responses must be 1 MiB or smaller.</small>
            {checks.map((item, index) => (
              <div className="runtime-request" key={index} role="group" aria-label={'HTTP check ' + (index + 1)}>
                <Field label="Path">
                  <input maxLength={512} value={item.path} placeholder="/health"
                    onChange={e => update(index, { path: e.target.value })} />
                </Field>
                <Field label="Status">
                  <input type="number" min={200} max={599} value={item.status}
                    onChange={e => update(index, { status: number(e) })} />
                </Field>
                <Field label="Contains · optional">
                  <input maxLength={160} value={item.contains || ''} placeholder="ready"
                    onChange={e => update(index, { contains: e.target.value || undefined })} />
                </Field>
                {checks.length > 1 && (
                  <IconButton icon={Trash2} label={'Remove HTTP check ' + (index + 1)}
                    onClick={() => patch({ checks: checks.filter((_, i) => i !== index) })} />
                )}
              </div>
            ))}
            {checks.length < 8 && (
              <button className="runtime-add" type="button" onClick={() => patch({ checks: [...checks, check()] })}>
                <Plus size={14} />Add check
              </button>
            )}
          </div>
          <Toggle label="Generate boundary cases" value={!!boundary}
            set={on => patch({ boundary: on ? { path: '', at: 50, below: '', from: '' } : undefined })}
            hint="Check values on both sides of an integer threshold. A failure identifies the input to replay." />
          {boundary && (
            <div className="runtime-block">
              <div className="runtime-param">
                <Field label="Path with {n}">
                  <input maxLength={512} value={boundary.path} placeholder="/shipping?amount={n}"
                    onChange={e => setBoundary({ path: e.target.value })} />
                </Field>
                <Field label="Threshold">
                  <input type="number" min={-1e9} max={1e9} value={boundary.at}
                    onChange={e => setBoundary({ at: number(e) })} />
                </Field>
              </div>
              <div className="cols">
                <Field label="Below">
                  <input maxLength={160} value={boundary.below} placeholder="paid"
                    onChange={e => setBoundary({ below: e.target.value })} />
                </Field>
                <Field label="At or above">
                  <input maxLength={160} value={boundary.from} placeholder="free"
                    onChange={e => setBoundary({ from: e.target.value })} />
                </Field>
              </div>
              <small>Require HTTP 200 and only the matching marker.
                {Number.isInteger(boundary.at) && ' Inputs: ' + boundaryInputs(boundary.at).join(', ')}.</small>
                <Toggle label="Sample a wider range" value={!!boundary.sample}
                  set={enabled => setBoundary({ sample: enabled ?
                    { min: Math.min(0, boundary.at - 50), max: Number(boundary.at) + 1000, seed: 42 } : undefined })}
                  hint="Add endpoints and up to 16 seeded samples. Baseline and patch receive the same values." />
                {boundary.sample && <div className="runtime-param">
                  {['min', 'max', 'seed'].map(key => <Field key={key}
                    label={{min: 'Minimum', max: 'Maximum', seed: 'Sample seed'}[key]}>
                    <input type="number" required min={key === 'seed' ? 0 : -2e9}
                      max={key === 'seed' ? 4294967295 : 2e9} value={boundary.sample[key]}
                      onChange={e => setBoundary({ sample: { ...boundary.sample, [key]: number(e) } })} />
                  </Field>)}
                </div>}
            </div>
          )}
          <Toggle label="Browser acceptance check" value={!!browser}
            set={on => patch({ browser: on ? { path: '/', text: '' } : undefined })}
            hint="Requires Playwright and its managed Chromium installed in Foundry. Only same-origin GET requests." />
          {browser && (
            <div className="runtime-block">
              <div className="cols">
                <Field label="Page path">
                  <input maxLength={512} value={browser.path}
                    onChange={e => setBrowser({ path: e.target.value })} />
                </Field>
                <Field label="Button · optional">
                  <input maxLength={160} value={browser.click || ''} placeholder="View cart"
                    onChange={e => setBrowser({ click: e.target.value || undefined })} />
                </Field>
              </div>
              <Field label="Exact visible text" hint="If a button is specified, the text must appear after the click.">
                <input maxLength={160} value={browser.text} placeholder="Your cart"
                  onChange={e => setBrowser({ text: e.target.value })} />
              </Field>
              <Toggle label="Save a screenshot with run evidence" value={!!browser.screenshot}
                set={screenshot => setBrowser({ screenshot })}
                hint="The PNG records visible page content. Use synthetic data only." />
            </div>
          )}
        </>
      )}
    </section>
  );
}
