import { useEffect, useRef, useState } from "react";
import type { StatusView } from "../../shared/types";
import { api } from "../api";
import { Popover } from "./Popover";

/**
 * The optional Beatport login, behind a button in the top bar. Logged out, it
 * explains what logging in does (and the risk) before asking for the password;
 * logged in, it says who you are and lets you switch Beatport off again,
 * optionally deleting everything Beatport supplied.
 *
 * The password is sent to the local server, which passes it to Beatport once
 * and forgets it. Only Beatport's access tokens are kept, on this computer.
 */
export function BeatportButton({ status, onChange }: { status: StatusView; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const user = status.beatport;
  return (
    <>
      <button
        ref={button}
        className={`beatport-button ${user ? "on" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        title={user ? `Logged in to Beatport as ${user.username}` : "Optional: log in to Beatport for BPM, key and genre"}
      >
        <span className="src-tag src-beatport" aria-hidden>
          B
        </span>
        {user ? "Beatport on" : "Beatport"}
      </button>
      {open && (
        <Popover
          anchor={button.current}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
          className="beatport-panel"
          role="dialog"
          label="Beatport"
        >
          {user ? (
            <LoggedIn username={user.username} onChange={onChange} />
          ) : (
            <LoginForm
              onLoggedIn={() => {
                onChange();
                setOpen(false);
              }}
            />
          )}
        </Popover>
      )}
    </>
  );
}

/** What logging in does, and what it never does: shown before the form. */
function Explainer() {
  return (
    <div className="beatport-explainer">
      <p>
        Setline can look up <strong>BPM, key and genre</strong> on Beatport for the tracks in your sets and sublists, with
        your own Beatport login (a free account is enough).
      </p>
      <ul>
        <li>It only <strong>reads</strong> the catalogue. It never touches your account, playlists or purchases.</li>
        <li>It only looks up tracks in your sets, each once, one request every two seconds.</li>
        <li>Your password goes to Beatport to log in and is not stored. Only Beatport's access token is kept, on this computer.</li>
      </ul>
      <p className="beatport-warning" role="note">
        <strong>Heads-up:</strong> Beatport's API is meant for its partners, and its terms don't invite apps like this to
        use it. Beatport could object to it or limit your account. Switch it off here at any time.
      </p>
    </div>
  );
}

function LoginForm({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => first.current?.focus(), []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("/api/beatport/login", { body: { username, password } });
      setPassword("");
      onLoggedIn();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="beatport-form">
      <h3>Beatport (optional)</h3>
      <Explainer />
      <label>
        Beatport username or email
        <input ref={first} value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
      </label>
      <label>
        Password
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          required
        />
      </label>
      {error && (
        <div className="error-text" role="alert">
          {error}
        </div>
      )}
      <div className="row gap">
        <button type="submit" className="primary" disabled={busy || !username.trim() || !password}>
          {busy ? "Logging in…" : "Log in to Beatport"}
        </button>
        <span className="muted">You can switch it off again here.</span>
      </div>
    </form>
  );
}

function LoggedIn({ username, onChange }: { username: string; onChange: () => void }) {
  const [deleteData, setDeleteData] = useState(false);
  const [busy, setBusy] = useState(false);
  const logout = async () => {
    setBusy(true);
    try {
      await api(`/api/beatport/logout${deleteData ? "?deleteData=1" : ""}`, { body: {} });
      onChange();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="beatport-form">
      <h3>Beatport</h3>
      <p>
        Logged in as <strong>{username}</strong>. Use <strong>Look up on Beatport</strong> in the set panel to fetch BPM, key
        and genre for the set's tracks; values from Beatport are marked{" "}
        <span className="src-tag src-beatport">B</span>.
      </p>
      <p className="muted">Read-only: Setline never changes anything in your Beatport account.</p>
      <label className="row gap">
        <input type="checkbox" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} />
        Also delete the BPM, keys and tags Beatport supplied
      </label>
      <div className="row gap">
        <button className="danger" onClick={logout} disabled={busy}>
          {busy ? "Switching off…" : "Log out and switch off"}
        </button>
      </div>
    </div>
  );
}
