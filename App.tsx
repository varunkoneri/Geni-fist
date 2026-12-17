























































































































































































































































































































import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { GenieScene } from './three/GenieScene';
import {
  ApiError,
  MAX_CLIENT_MESSAGE_CHARS,
  createSession,
  describeError,
  sendWish,
  type GenieSession,
} from './api';

type Phase = 'idle' | 'summoning' | 'active' | 'exhausted' | 'expired';

type ChatMessage = {
  id: string;
  role: 'user' | 'genie';
  text: string;
  offline?: boolean;
  failed?: boolean;
};

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

function formatRemaining(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

const GREETING =
  '凡人啊，我是这盏神灯里的灯灵。你有三个愿望，从我出灯的那一刻起，一小时内有效。想好了就开口吧。';

export default function App() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [session, setSession] = useState<GenieSession | null>(null);
  const [clockOffset, setClockOffset] = useState(0);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [burstKey, setBurstKey] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [offlineMode, setOfflineMode] = useState(false);
  const [countdownPaused, setCountdownPaused] = useState(false);

  const listRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const remainingMs = session ? Math.max(0, session.expiresAt - (nowMs + clockOffset)) : 0;
  const questionsRemaining = session?.questionsRemaining ?? session?.maxQuestions ?? 3;
  const maxQuestions = session?.maxQuestions ?? 3;
  const awake = phase === 'summoning' || phase === 'active';

  /* ------------------------------------------------------------- countdown */
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (phase === 'active' && session && remainingMs <= 0) {
      setPhase('expired');
      setCountdownPaused(false);
    }
  }, [phase, session, remainingMs]);

  useEffect(() => {
    if (!session) return;
    setClockOffset(session.serverNow - Date.now());
  }, [session]);

  /* ------------------------------------------------------------- scrolling */
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, pending]);

  const pushMessage = useCallback((message: Omit<ChatMessage, 'id'>) => {
    setMessages((prev) => [...prev, { ...message, id: nextId(message.role) }]);
  }, []);

  /* ---------------------------------------------------------------- summon */
  const summon = useCallback(async () => {
    if (phase === 'summoning' || phase === 'active') return;
    setError(null);
    setMessages([]);
    setPhase('summoning');
    setBurstKey((key) => key + 1);
    try {
      const fresh = await createSession();
      setSession(fresh);
      setClockOffset(fresh.serverNow - Date.now());
      setOfflineMode(false);
      setPhase('active');
      pushMessage({ role: 'genie', text: GREETING });
      window.setTimeout(() => inputRef.current?.focus(), 120);
    } catch (err) {
      setPhase('idle');
      setSession(null);
      setError(describeError(err));
    }
  }, [phase, pushMessage]);

  /* ------------------------------------------------------------------ chat */
  const submit = useCallback(async () => {
    if (pending || !session || phase !== 'active') return;
    const text = input.trim();
    if (!text) return;
    if (text.length > MAX_CLIENT_MESSAGE_CHARS) {
      setError(`愿望太长了，请精简到 ${MAX_CLIENT_MESSAGE_CHARS} 字以内。`);
      return;
    }
    setError(null);
    setInput('');
    pushMessage({ role: 'user', text });
    setPending(true);
    try {
      const reply = await sendWish(session.sessionId, text);
      setSession((prev) => (prev ? { ...prev, ...reply } : prev));
      setClockOffset(reply.serverNow - Date.now());
      setOfflineMode(reply.mode === 'offline');
      pushMessage({ role: 'genie', text: reply.reply, offline: reply.mode === 'offline' });
      if (reply.questionsRemaining <= 0) {
        setPhase('exhausted');
      }
    } catch (err) {
      const code = err instanceof ApiError ? err.code : 'unknown';
      if (code === 'session_expired') {
        setPhase('expired');
      } else if (code === 'wishes_exhausted') {
        setPhase('exhausted');
        setSession((prev) => (prev ? { ...prev, questionsRemaining: 0 } : prev));
      } else {
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last?.role === 'user') next[next.length - 1] = { ...last, failed: true };
          return next;
        });
        setInput(text);
      }
      setError(describeError(err));
    } finally {
      setPending(false);
    }
  }, [input, pending, phase, pushMessage, session]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  };

  const reset = useCallback(() => {
    setPhase('idle');
    setSession(null);
    setMessages([]);
    setInput('');
    setError(null);
    setPending(false);
    setOfflineMode(false);
    setCountdownPaused(false);
  }, []);

  const composerDisabled = pending || phase !== 'active';

  const statusLabel = useMemo(() => {
    if (phase === 'idle') return '灯灵在灯里沉睡';
    if (phase === 'summoning') return '烟雾正在升起…';
    if (phase === 'active') return pending ? '灯灵正在思考…' : '灯灵已出灯，等待你的愿望';
    if (phase === 'exhausted') return '三个愿望已用完，灯灵回到灯里';
    return '一小时的沙漏已漏完，灯灵回到灯里';
  }, [pending, phase]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          <div>
            <h1>神灯精灵 · Lamp Genie 3D</h1>
            <p>三个愿望 · 一小时对话 · 3D 灯灵</p>
          </div>
        </div>
        <div className="hud" aria-live="off">
          <div className="hud-chip" title="剩余愿望">
            <span className="hud-label">愿望</span>
            <span className="wish-dots" aria-label={`剩余 ${questionsRemaining} / ${maxQuestions} 个愿望`}>
              {Array.from({ length: maxQuestions }).map((_, index) => (
                <i key={index} className={index < questionsRemaining ? 'dot on' : 'dot'} />
              ))}
            </span>
          </div>
          <div className="hud-chip" title="剩余时间">
            <span className="hud-label">时间</span>
            <span className={remainingMs <= 300_000 && session ? 'timer warn' : 'timer'}>
              {session ? formatRemaining(remainingMs) : '60:00'}
            </span>
          </div>
        </div>
      </header>

      <main className="stage">
        <section className="scene-panel">
          <GenieScene awake={awake} thinking={pending} burstKey={burstKey} onSummon={summon} />
          <div className="scene-overlay">
            <p className="scene-status">{statusLabel}</p>
            {phase === 'idle' && (
              <button type="button" className="primary-btn" onClick={summon}>
                擦亮神灯
              </button>
            )}
            {(phase === 'exhausted' || phase === 'expired') && (
              <button type="button" className="ghost-btn" onClick={reset}>
                换一盏新灯
              </button>
            )}
          </div>
          {offlineMode && <p className="offline-badge">演示模式：服务端未配置 OPENAI_API_KEY</p>}
        </section>

        <section className="chat-panel">
          <div className="chat-list" ref={listRef} role="log" aria-live="polite" aria-label="对话记录">
            {messages.length === 0 && (
              <div className="empty-state">
                <h2>擦亮神灯，许下三个愿望</h2>
                <p>点击 3D 神灯或“擦亮神灯”按钮。灯灵出灯后一小时内有效，最多回答三个愿望。</p>
                <ul>
                  <li>可以问知识、灵感、写作、取名、谜语</li>
                  <li>不要输入密码、证件号等敏感信息</li>
                  <li>灯灵的回答仅用于娱乐，不是专业建议</li>
                </ul>
              </div>
            )}
            {messages.map((message) => (
              <article
                key={message.id}
                className={`bubble ${message.role === 'user' ? 'from-user' : 'from-genie'}${
                  message.failed ? ' failed' : ''
                }`}
              >
                <span className="bubble-role">{message.role === 'user' ? '你' : '灯灵'}</span>
                <p className="bubble-text">{message.text}</p>
              </article>
            ))}
            {pending && (
              <article className="bubble from-genie typing">
                <span className="bubble-role">灯灵</span>
                <p className="bubble-text">烟雾正在聚拢…</p>
              </article>
            )}
          </div>

          {error && (
            <p className="error-bar" role="alert">
              {error}
            </p>
          )}

          <form
            className="composer"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <textarea
              ref={inputRef}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={onKeyDown}
              placeholder={
                composerDisabled
                  ? phase === 'idle'
                    ? '先擦亮神灯…'
                    : '灯灵现在无法回应…'
                  : '说出你的愿望（Enter 发送，Shift+Enter 换行）'
              }
              rows={2}
              maxLength={MAX_CLIENT_MESSAGE_CHARS}
              disabled={composerDisabled}
              aria-label="向灯灵许愿"
            />
            <button type="submit" className="primary-btn" disabled={composerDisabled || !input.trim()}>
              {pending ? '…' : '许愿'}
            </button>
          </form>
          <p className="counter">
            {input.length}/{MAX_CLIENT_MESSAGE_CHARS}
            {session ? ` · 已用 ${session.questionsUsed}/${maxQuestions} 个愿望` : ' · 尚未召唤'}
            {countdownPaused ? ' · 沙漏暂停' : ''}
          </p>
        </section>
      </main>

      <footer className="footer">
        <p>
          由服务端代理调用 OpenAI 兼容接口，API Key 不会出现在浏览器中。对话仅用于娱乐，请勿输入个人敏感信息。
        </p>
      </footer>
    </div>
  );
}
