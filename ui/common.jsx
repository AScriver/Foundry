import { useEffect, useRef, useState } from 'react';
import { X, AlertCircle, Trash2, Loader, Pause, CircleDot, Clock, CheckCircle2, OctagonX } from 'lucide-react';
export const uid = () => crypto.randomUUID();
export const copy = structuredClone;
export const time = (value) => new Date(value).toLocaleTimeString('en-GB', { hour12: false });
export const stamp = (value) =>
  new Date(value).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
export const duration = (ms) =>
  !Number.isFinite(ms)
    ? '—'
    : ms < 60000
      ? Math.floor(ms / 1000) + 's'
      : Math.floor(ms / 60000) + 'm ' + Math.floor((ms % 60000) / 1000) + 's';
export const active = (r) => ['running', 'waiting', 'paused', 'stopping'].includes(r?.status);
export const fileLink = (r, f) => '/api/runs/' + r.id + '/' + f.kind;
export async function api(route, data) {
  const res = await fetch(
    '/api/' + route,
    data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Foundry': api.nonce },
          body: JSON.stringify(data),
        }
      : {},
  );
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || 'Request failed.');
  if (json.nonce) api.nonce = json.nonce;
  return json;
}
export function IconButton({ icon: Icon, label, className = '', size = 16, ...props }) {
  return (
    <button type="button" title={label} aria-label={label} className={'icon ' + className} {...props}>
      <Icon size={size} style={{ width: size, height: size }} />
    </button>
  );
}
export function Status({ status, short }) {
  const [label, Icon] = {
    running: ['Running', Loader],
    completed: ['Completed', CheckCircle2],
    waiting: ['Awaiting approval', Clock],
    failed: ['Failed', AlertCircle],
    paused: ['Paused', Pause],
    rejected: ['Rejected', OctagonX],
    stopped: ['Stopped', OctagonX],
    stopping: ['Stopping', Loader],
    interrupted: ['Interrupted', OctagonX],
    draft: ['Draft', CircleDot],
    blocked: ['Blocked', AlertCircle],
    skipped: ['Skipped', CircleDot],
    revised: ['Changes requested', CircleDot],
    queued: ['Queued', Clock],
    configured: ['Wiring valid', null],
  }[status] || ['Ready', null];
  return (
    <span className={'status ' + (status || 'ready')} title={label}>
      {Icon ? <Icon size={14} className={Icon === Loader ? 'spin' : ''} /> : <i className="dot" />}
      {!short && label}
    </span>
  );
}
export function Menu({ trigger, children, align = 'left' }) {
  const [open, set] = useState(false),
    el = useRef();
  useEffect(() => {
    const click = (e) => {
      if (!el.current?.contains(e.target)) set(false);
    };
    const key = (e) => {
      if (e.key === 'Escape') set(false);
    };
    if (open) {
      document.addEventListener('pointerdown', click);
      document.addEventListener('keydown', key);
    }
    return () => {
      document.removeEventListener('pointerdown', click);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <div className="menu" ref={el}>
      {trigger(() => set(!open), open)}
      {open && (
        <div className={'popup ' + align} onClick={() => set(false)}>
          {children}
        </div>
      )}
    </div>
  );
}
export function Dialog({
  title,
  subtitle,
  close,
  children,
  onSave,
  saveLabel = 'Save changes',
  onDelete,
  deleteLabel = 'Remove',
  wide,
  disabled,
  extra,
}) {
  const el = useRef(),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false);
  useEffect(() => {
    const dialog = el.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  async function handle(fn) {
    try {
      setBusy(true);
      setError('');
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={el}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
      onClick={(e) => {
        if (e.target === el.current) close();
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (onSave && !busy && !disabled) handle(onSave);
        }}
      >
        <header>
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <IconButton icon={X} label="Close" onClick={close} />
        </header>
        <div className="body">{children}</div>
        {error && (
          <div className="error">
            <AlertCircle size={16} />
            {error}
          </div>
        )}
        {(onDelete || onSave || extra) && (
          <footer>
            {onDelete &&
              (confirm ? (
                <button type="button" className="danger" disabled={busy} onClick={() => handle(onDelete)}>
                  Confirm removal
                </button>
              ) : (
                <button type="button" className="ghost red" onClick={() => setConfirm(true)}>
                  <Trash2 />
                  {deleteLabel}
                </button>
              ))}
            <span className="spacer" />
            {extra}
            {onSave && (
              <>
                <button type="button" onClick={close}>
                  Cancel
                </button>
                <button type="submit" className="primary" disabled={disabled || busy}>
                  {busy ? <Loader className="spin" /> : null}
                  {saveLabel}
                </button>
              </>
            )}
          </footer>
        )}
      </form>
    </dialog>
  );
}
export function Field({ label, hint, children }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  );
}
export function Toggle({ value, set, label, hint }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
      <span>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}
export function field(obj, set, key) {
  return { value: obj[key] ?? '', onChange: (e) => set({ ...obj, [key]: e.target.value }) };
}
export function Problem({ message }) {
  return message ? (
    <div className="error">
      <AlertCircle size={16} />
      {message}
    </div>
  ) : null;
}
export function Info({ children }) {
  return <div className="info">{children}</div>;
}
