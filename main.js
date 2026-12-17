



















































































































































































































































































































































































































/**
 * Lamp Genie 3D - front-end controller (vanilla JS, no framework).
 *
 * Security notes:
 *  - No API key or upstream URL lives here; every model call goes through the
 *    server-side proxy at /api/genie/*.
 *  - The wish/time budget shown in the UI is display only. The authoritative
 *    limit is enforced by the server; the client just mirrors the server reply.
 *  - All model output is inserted with textContent, never innerHTML, so a
 *    crafted answer cannot inject markup (CWE-79).
 */
import { createGenieScene } from './scene.js';

const MAX_CLIENT_MESSAGE_CHARS = 600;
const REQUEST_TIMEOUT_MS = 30_000;

const GREETING =
  '凡人啊，我是这盏神灯里的灯灵。你有三个愿望，从我出灯的那一刻起，一小时内有效。想好了就开口吧。';

const ERROR_TEXT = {
  rate_limited: '灯灵太忙了，请稍等片刻再试。',
  too_many_sessions: '你已经擦亮太多盏神灯了，请等旧的神灯熄灭后再来。',
  session_not_found: '这盏神灯已经找不到了，请重新擦亮一盏。',
  session_expired: '一个小时的沙漏已经漏完，灯灵回到了灯里。',
  wishes_exhausted: '三个愿望都用完了，灯灵回到灯里沉睡。',
  busy: '灯灵还在回答上一个愿望，请稍等。',
  upstream_unavailable: '灯灵与智慧源头失联了，请稍后再试。',
  timeout: '灯灵思考得太久，请稍后再试。',
  network_error: '网络断了，请检查连接后重试。',
  bad_origin: '请求来源不被允许。',
  empty_message: '愿望不能是空的。',
  message_too_long: '愿望太长了，请精简到 600 字以内。',
  invalid_session_id: '会话无效，请重新擦亮神灯。',
  payload_too_large: '内容太大了。',
  invalid_response: '灯灵的回答格式异常，请稍后再试。',
};

const PHASE = {
  IDLE: 'idle',
  SUMMONING: 'summoning',
  ACTIVE: 'active',
  EXHAUSTED: 'exhausted',
  EXPIRED: 'expired',
};

/* ------------------------------------------------------------------- api */

class ApiError extends Error {
  constructor(status, code) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

async function postJson(path, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type') || '';
    let payload = null;
    if (contentType.includes('application/json')) {
      payload = await response.json().catch(() => null);
    }

    if (!response.ok) {
      const code =
        payload && typeof payload === 'object' && typeof payload.error === 'string'
          ? payload.error
          : `http_${response.status}`;
      throw new ApiError(response.status, code);
    }
    if (!payload || typeof payload !== 'object') {
      throw new ApiError(500, 'invalid_response');
    }
    return payload;
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new ApiError(504, 'timeout');
    }
    throw new ApiError(0, 'network_error');
  } finally {
    clearTimeout(timer);
  }
}

const createSession = () => postJson('/api/genie/session', {});
const sendWish = (sessionId, message) =>
  postJson('/api/genie/chat', { sessionId, message: message.slice(0, MAX_CLIENT_MESSAGE_CHARS) });

function describeError(error) {
  if (error instanceof ApiError) {
    return ERROR_TEXT[error.code] || `灯灵遇到了未知问题（${error.code}）。`;
  }
  return '灯灵遇到了未知问题，请稍后再试。';
}

/* ------------------------------------------------------------------- dom */

const el = (id) => document.getElementById(id);

const dom = {
  scene: el('scene-mount'),
  status: el('scene-status'),
  summonBtn: el('btn-summon'),
  resetBtn: el('btn-reset'),
  offlineBadge: el('offline-badge'),
  list: el('chat-list'),
  empty: el('empty-state'),
  errorBar: el('error-bar'),
  form: el('composer'),
  input: el('wish-input'),
  sendBtn: el('btn-send'),
  counter: el('counter'),
  wishDots: el('wish-dots'),
  timer: el('timer'),
};

/* ----------------------------------------------------------------- state */

const state = {
  phase: PHASE.IDLE,
  session: null,
  clockOffset: 0,
  pending: false,
  offlineMode: false,
};

const scene = createGenieScene(dom.scene, { onSummon: () => void summon() });

/* ----------------------------------------------------------------- utils */

function formatRemaining(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (value) => String(value).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function remainingMs() {
  if (!state.session) return 0;
  return Math.max(0, state.session.expiresAt - (Date.now() + state.clockOffset));
}

function questionsRemaining() {
  if (!state.session) return state.session?.maxQuestions ?? 3;
  return state.session.questionsRemaining;
}

function maxQuestions() {
  return state.session?.maxQuestions ?? 3;
}

/* ----------------------------------------------------------------- views */

function renderHud() {
  const remaining = questionsRemaining();
  const total = maxQuestions();
  dom.wishDots.replaceChildren();
  for (let i = 0; i < total; i++) {
    const dot = document.createElement('i');
    dot.className = i < remaining ? 'dot on' : 'dot';
    dom.wishDots.appendChild(dot);
  }
  dom.wishDots.setAttribute('aria-label', `剩余 ${remaining} / ${total} 个愿望`);

  const ms = remainingMs();
  dom.timer.textContent = state.session ? formatRemaining(ms) : '60:00';
  dom.timer.className = state.session && ms <= 300_000 ? 'timer warn' : 'timer';
}

function renderScene() {
  const awake = state.phase === PHASE.SUMMONING || state.phase === PHASE.ACTIVE;
  scene.setAwake(awake);
  scene.setThinking(state.pending);

  dom.summonBtn.hidden = state.phase !== PHASE.IDLE;
  dom.resetBtn.hidden = !(state.phase === PHASE.EXHAUSTED || state.phase === PHASE.EXPIRED);
  dom.offlineBadge.hidden = !state.offlineMode;

  let label;
  if (state.phase === PHASE.IDLE) label = '灯灵在灯里沉睡';
  else if (state.phase === PHASE.SUMMONING) label = '烟雾正在升起…';
  else if (state.phase === PHASE.ACTIVE) {
    label = state.pending ? '灯灵正在思考…' : '灯灵已出灯，等待你的愿望';
  } else if (state.phase === PHASE.EXHAUSTED) label = '三个愿望已用完，灯灵回到灯里';
  else label = '一小时的沙漏已漏完，灯灵回到灯里';
  dom.status.textContent = label;
}

function renderComposer() {
  const disabled = state.pending || state.phase !== PHASE.ACTIVE;
  dom.input.disabled = disabled;
  dom.sendBtn.disabled = disabled || !dom.input.value.trim();
  dom.sendBtn.textContent = state.pending ? '…' : '许愿';
  if (disabled) {
    dom.input.placeholder =
      state.phase === PHASE.IDLE ? '先擦亮神灯…' : '灯灵现在无法回应…';
  } else {
    dom.input.placeholder = '说出你的愿望（Enter 发送，Shift+Enter 换行）';
  }
  const used = state.session ? state.session.questionsUsed : 0;
  dom.counter.textContent = `${dom.input.value.length}/${MAX_CLIENT_MESSAGE_CHARS} · ${
    state.session ? `已用 ${used}/${maxQuestions()} 个愿望` : '尚未召唤'
  }`;
}

function setError(message) {
  if (message) {
    dom.errorBar.textContent = message;
    dom.errorBar.hidden = false;
  } else {
    dom.errorBar.textContent = '';
    dom.errorBar.hidden = true;
  }
}

function scrollToBottom() {
  dom.list.scrollTop = dom.list.scrollHeight;
}

/** Append a chat bubble. Text is set via textContent: no HTML injection path. */
function pushMessage({ role, text, offline = false, failed = false }) {
  dom.empty.hidden = true;
  const article = document.createElement('article');
  article.className = `bubble ${role === 'user' ? 'from-user' : 'from-genie'}${failed ? ' failed' : ''}${
    offline ? ' offline' : ''
  }`;

  const label = document.createElement('span');
  label.className = 'bubble-role';
  label.textContent = role === 'user' ? '你' : '灯灵';

  const body = document.createElement('p');
  body.className = 'bubble-text';
  body.textContent = text;

  article.append(label, body);
  dom.list.appendChild(article);
  scrollToBottom();
  return article;
}

let typingBubble = null;

function setTyping(active) {
  if (active) {
    if (typingBubble) return;
    dom.empty.hidden = true;
    typingBubble = pushMessage({ role: 'genie', text: '烟雾正在聚拢…' });
    typingBubble.classList.add('typing');
  } else if (typingBubble) {
    typingBubble.remove();
    typingBubble = null;
  }
}

function clearMessages() {
  setTyping(false);
  for (const node of Array.from(dom.list.querySelectorAll('.bubble'))) node.remove();
  dom.empty.hidden = false;
}

function markLastUserFailed() {
  const bubbles = dom.list.querySelectorAll('.bubble.from-user');
  const last = bubbles[bubbles.length - 1];
  if (last) last.classList.add('failed');
}

function renderAll() {
  renderHud();
  renderScene();
  renderComposer();
}

/* --------------------------------------------------------------- actions */

function setPhase(phase) {
  state.phase = phase;
  renderAll();
}

async function summon() {
  if (state.phase === PHASE.SUMMONING || state.phase === PHASE.ACTIVE) return;
  setError(null);
  clearMessages();
  state.offlineMode = false;
  setPhase(PHASE.SUMMONING);
  scene.burst();
  try {
    const fresh = await createSession();
    state.session = fresh;
    state.clockOffset = fresh.serverNow - Date.now();
    setPhase(PHASE.ACTIVE);
    pushMessage({ role: 'genie', text: GREETING });
    dom.input.focus();
  } catch (error) {
    state.session = null;
    setPhase(PHASE.IDLE);
    setError(describeError(error));
  }
}

async function submit() {
  if (state.pending || !state.session || state.phase !== PHASE.ACTIVE) return;
  const text = dom.input.value.trim();
  if (!text) return;
  if (text.length > MAX_CLIENT_MESSAGE_CHARS) {
    setError(`愿望太长了，请精简到 ${MAX_CLIENT_MESSAGE_CHARS} 字以内。`);
    return;
  }

  setError(null);
  dom.input.value = '';
  pushMessage({ role: 'user', text });
  state.pending = true;
  setTyping(true);
  renderAll();

  try {
    const reply = await sendWish(state.session.sessionId, text);
    state.session = { ...state.session, ...reply };
    state.clockOffset = reply.serverNow - Date.now();
    state.offlineMode = reply.mode === 'offline';
    setTyping(false);
    pushMessage({ role: 'genie', text: reply.reply, offline: reply.mode === 'offline' });
    state.pending = false;
    if (reply.questionsRemaining <= 0) setPhase(PHASE.EXHAUSTED);
    else renderAll();
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'unknown';
    state.pending = false;
    setTyping(false);
    if (code === 'session_expired') {
      setPhase(PHASE.EXPIRED);
    } else if (code === 'wishes_exhausted') {
      state.session = { ...state.session, questionsRemaining: 0, questionsUsed: maxQuestions() };
      setPhase(PHASE.EXHAUSTED);
    } else {
      markLastUserFailed();
      dom.input.value = text;
      renderAll();
    }
    setError(describeError(error));
  }
}

function reset() {
  state.phase = PHASE.IDLE;
  state.session = null;
  state.pending = false;
  state.offlineMode = false;
  dom.input.value = '';
  setTyping(false);
  clearMessages();
  setError(null);
  renderAll();
}

/* ---------------------------------------------------------------- events */

dom.summonBtn.addEventListener('click', () => void summon());
dom.resetBtn.addEventListener('click', () => reset());

dom.form.addEventListener('submit', (event) => {
  event.preventDefault();
  void submit();
});

dom.input.addEventListener('input', () => renderComposer());

dom.input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    void submit();
  }
});

/* countdown + expiry watchdog (server remains the source of truth) */
window.setInterval(() => {
  if (state.phase === PHASE.ACTIVE && state.session && remainingMs() <= 0) {
    setPhase(PHASE.EXPIRED);
    return;
  }
  if (state.session) renderHud();
}, 500);

window.addEventListener('pagehide', () => scene.dispose());

renderAll();
