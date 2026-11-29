import { useState, type FormEvent } from "react";
import { ArrowUpRight, Eye, EyeOff } from "lucide-react";
import "./login.css";

type Credentials = { username: string; password: string };

export function Login({
  destination,
  onLogin,
}: {
  destination: string;
  onLogin: (credentials: Credentials) => Promise<void>;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      await onLogin({ username: username.trim(), password });
    } catch (e) {
      setError(e instanceof Error ? e.message : "登录失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="access-screen">
      <section className="access-card" aria-labelledby="login-title">
        <div className="access-brand">
          <span aria-hidden="true">
            T<ArrowUpRight size={11} />
          </span>
          TrackJob
        </div>
        <h1 id="login-title">登录{destination}</h1>
        <form onSubmit={submit}>
          <label htmlFor="login-username">账号</label>
          <input
            id="login-username"
            name="username"
            autoComplete="username"
            autoCapitalize="none"
            spellCheck={false}
            required
            value={username}
            onChange={(e) => setUsername(e.target.value)}
          />
          <label htmlFor="login-password">密码</label>
          <div className="access-password">
            <input
              id="login-password"
              name="password"
              type={visible ? "text" : "password"}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <button
              type="button"
              onClick={() => setVisible(!visible)}
              aria-label={visible ? "隐藏密码" : "显示密码"}
              aria-pressed={visible}
            >
              {visible ? <EyeOff size={19} /> : <Eye size={19} />}
            </button>
          </div>
          {error && (
            <p className="access-error" role="alert">
              {error}
            </p>
          )}
          <button className="access-submit" type="submit" disabled={busy}>
            {busy ? "正在登录…" : "登录"}
            <ArrowUpRight size={18} aria-hidden="true" />
          </button>
        </form>
      </section>
    </div>
  );
}
