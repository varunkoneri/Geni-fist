











































































































export type GenieSession = {
  sessionId: string;
  expiresAt: number;
  serverNow: number;
  maxQuestions: number;
  questionsUsed: number;
  questionsRemaining: number;
  ttlMs: number;
};

export type ChatReply = GenieSession & {
  reply: string;
  mode: 'openai' | 'offline';
};

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

const MAX_CLIENT_MESSAGE_CHARS = 600;
const REQUEST_TIMEOUT_MS = 30_000;

async function postJson<T>(path: string, body: unknown): Promise<T> {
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
    let payload: unknown = null;
    if (contentType.includes('application/json')) {
      payload = await response.json().catch(() => null);
    }

    if (!response.ok) {
      const code =
        payload && typeof payload === 'object' && typeof (payload as { error?: unknown }).error === 'string'
          ? (payload as { error: string }).error
          : `http_${response.status}`;
      throw new ApiError(response.status, code);
    }
    if (!payload || typeof payload !== 'object') {
      throw new ApiError(500, 'invalid_response');
    }
    return payload as T;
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

export function createSession(): Promise<GenieSession> {
  return postJson<GenieSession>('/api/genie/session', {});
}

export function sendWish(sessionId: string, message: string): Promise<ChatReply> {
  return postJson<ChatReply>('/api/genie/chat', {
    sessionId,
    message: message.slice(0, MAX_CLIENT_MESSAGE_CHARS),
  });
}

const ERROR_TEXT: Record<string, string> = {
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
};

export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    return ERROR_TEXT[error.code] || `灯灵遇到了未知问题（${error.code}）。`;
  }
  return '灯灵遇到了未知问题，请稍后再试。';
}

export { MAX_CLIENT_MESSAGE_CHARS };
