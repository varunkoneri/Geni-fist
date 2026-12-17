



















































































































































































































































































































































/**
 * Integration tests for the Lamp Genie backend.
 *
 * They spawn the real server (server/index.mjs) against a temporary SQLite
 * database and a mock OpenAI-compatible upstream, then assert the security
 * boundaries: the 3-wish budget, the 1-hour window, wish refunds, payload
 * validation, same-origin checks, header hardening and path traversal.
 */
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(import.meta.dirname, '..');

/* ------------------------------------------------------------ mock upstream */

const upstream = {
  calls: [],
  failNext: false,
  lastAuth: null,
};

const mockServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    upstream.lastAuth = req.headers.authorization || null;
    upstream.calls.push(Buffer.concat(chunks).toString('utf8'));
    if (upstream.failNext) {
      upstream.failNext = false;
      res.writeHead(500, { 'content-type': 'application/json' });
      // A deliberately leaky error body: the proxy must never forward it.
      res.end(JSON.stringify({ error: 'boom', secret: 'sk-must-not-leak' }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: '凡人啊，愿望已收到。' } }] }));
  });
});

/* ------------------------------------------------------------- server boot */

let tmpDir;
let dbPath;
let child;
let base;

async function waitForHealth(url, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return await res.json();
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('server did not become healthy');
}

before(async () => {
  tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'genie-test-'));
  dbPath = path.join(tmpDir, 'genie.sqlite');

  await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
  const mockPort = mockServer.address().port;

  const port = 18000 + Math.floor(Math.random() * 2000);
  base = `http://127.0.0.1:${port}`;

  child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      SITE_DB_PATH: dbPath,
      GENIE_MAX_QUESTIONS: '3',
      GENIE_SESSION_TTL_MS: '3600000',
      GENIE_MAX_LIVE_SESSIONS: '200',
      OPENAI_API_KEY: 'test-key-not-real',
      OPENAI_MODEL: 'gpt-4o-mini',
      OPENAI_BASE_URL: `http://127.0.0.1:${mockPort}`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.resume();
  child.stderr.resume();

  await waitForHealth(base);
});

after(async () => {
  if (child) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  mockServer.close();
  if (tmpDir) await fsp.rm(tmpDir, { recursive: true, force: true });
});

/* ---------------------------------------------------------------- helpers */

async function postJson(pathname, body, headers = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  return { res, json };
}

async function newSession() {
  const { res, json } = await postJson('/api/genie/session', {});
  assert.equal(res.status, 201);
  return json;
}

function readDb() {
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
}

/* ------------------------------------------------------------------ tests */

describe('session budget', () => {
  it('issues a 64-hex session id with 3 wishes and a 1 hour window', async () => {
    const session = await newSession();
    assert.match(session.sessionId, /^[a-f0-9]{64}$/);
    assert.equal(session.maxQuestions, 3);
    assert.equal(session.questionsRemaining, 3);
    assert.equal(session.ttlMs, 3_600_000);
    assert.ok(session.expiresAt - session.serverNow === 3_600_000);
  });

  it('answers exactly three wishes, then refuses with 403 wishes_exhausted', async () => {
    const { sessionId } = await newSession();

    for (let i = 1; i <= 3; i++) {
      const { res, json } = await postJson('/api/genie/chat', { sessionId, message: `愿望 ${i}` });
      assert.equal(res.status, 200);
      assert.equal(json.mode, 'openai');
      assert.equal(json.questionsUsed, i);
      assert.equal(json.questionsRemaining, 3 - i);
      assert.ok(json.reply.length > 0);
    }

    const fourth = await postJson('/api/genie/chat', { sessionId, message: '第四个愿望' });
    assert.equal(fourth.res.status, 403);
    assert.equal(fourth.json.error, 'wishes_exhausted');
  });

  it('never overspends wishes under parallel requests', async () => {
    const { sessionId } = await newSession();
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => postJson('/api/genie/chat', { sessionId, message: `并发 ${i}` })),
    );
    const ok = results.filter((r) => r.res.status === 200);
    const rejected = results.filter((r) => r.res.status !== 200);
    assert.ok(ok.length <= 3, `expected at most 3 successes, got ${ok.length}`);
    assert.ok(rejected.length >= 3);
    for (const r of rejected) {
      assert.ok(['wishes_exhausted', 'busy'].includes(r.json.error), `unexpected error ${r.json.error}`);
    }

    const db = readDb();
    const row = db.prepare('SELECT questions_used FROM sessions WHERE id = ?').get(sessionId);
    db.close();
    assert.ok(row.questions_used <= 3, `questions_used overspent: ${row.questions_used}`);
  });

  it('rejects a session whose hourglass ran out with 410 session_expired', async () => {
    const { sessionId } = await newSession();
    const db = readDb();
    db.prepare('UPDATE sessions SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, sessionId);
    db.close();

    const { res, json } = await postJson('/api/genie/chat', { sessionId, message: '过期了还能许愿吗' });
    assert.equal(res.status, 410);
    assert.equal(json.error, 'session_expired');

    const status = await fetch(`${base}/api/genie/session/${sessionId}`);
    const statusJson = await status.json();
    assert.equal(statusJson.expired, true);
  });
});

describe('wish accounting', () => {
  it('refunds the wish when the upstream call fails and never leaks the upstream body', async () => {
    const { sessionId } = await newSession();
    upstream.failNext = true;

    const { res, json } = await postJson('/api/genie/chat', { sessionId, message: '这次会失败' });
    assert.equal(res.status, 502);
    assert.equal(json.error, 'upstream_unavailable');
    assert.ok(!JSON.stringify(json).includes('sk-must-not-leak'));

    const after = await fetch(`${base}/api/genie/session/${sessionId}`).then((r) => r.json());
    assert.equal(after.questionsUsed, 0);
    assert.equal(after.questionsRemaining, 3);

    const db = readDb();
    const rows = db.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ?').all(sessionId);
    db.close();
    assert.equal(rows[0].n, 0, 'the failed turn must not leave an orphan user message');
  });

  it('sends the server-side key to the upstream and never to the browser', async () => {
    const { sessionId } = await newSession();
    upstream.calls.length = 0;
    const { res, json } = await postJson('/api/genie/chat', { sessionId, message: '你的钥匙在哪里' });
    assert.equal(res.status, 200);
    assert.equal(upstream.lastAuth, 'Bearer test-key-not-real');
    assert.ok(!JSON.stringify(json).includes('test-key-not-real'));
    assert.ok(upstream.calls.length === 1);
    const sent = JSON.parse(upstream.calls[0]);
    assert.equal(sent.messages[0].role, 'system');
    assert.ok(sent.messages[0].content.includes('灯灵'));
  });

  it('strips control characters before storing the wish', async () => {
    const { sessionId } = await newSession();
    const { res } = await postJson('/api/genie/chat', {
      sessionId,
      message: '你好\u0007世界\u001b[31m',
    });
    assert.equal(res.status, 200);

    const db = readDb();
    const row = db
      .prepare("SELECT content FROM messages WHERE session_id = ? AND role = 'user' ORDER BY id DESC LIMIT 1")
      .get(sessionId);
    db.close();
    assert.equal(row.content.includes('\u0007'), false);
    assert.equal(row.content.includes('\u001b'), false);
    assert.equal(row.content, '你好世界[31m');
  });
});

describe('input validation', () => {
  it('rejects a non-JSON content type with 415', async () => {
    const { sessionId } = await newSession();
    const res = await fetch(`${base}/api/genie/chat`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ sessionId, message: 'hi' }),
    });
    assert.equal(res.status, 415);
  });

  it('rejects an oversized body with 413', async () => {
    const res = await fetch(`${base}/api/genie/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: 'a'.repeat(64), message: 'x'.repeat(20_000) }),
    });
    assert.equal(res.status, 413);
  });

  it('rejects malformed session ids and empty messages with 400', async () => {
    const bad = await postJson('/api/genie/chat', { sessionId: '../../etc/passwd', message: 'x' });
    assert.equal(bad.res.status, 400);
    assert.equal(bad.json.error, 'invalid_session_id');

    const { sessionId } = await newSession();
    const empty = await postJson('/api/genie/chat', { sessionId, message: '   ' });
    assert.equal(empty.res.status, 400);
    assert.equal(empty.json.error, 'empty_message');
  });

  it('blocks cross-origin state changes with 403 bad_origin', async () => {
    const { res, json } = await postJson(
      '/api/genie/session',
      {},
      { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    );
    assert.equal(res.status, 403);
    assert.equal(json.error, 'bad_origin');
  });
});

describe('http hardening', () => {
  it('serves the page with a strict CSP and no sniffing', async () => {
    const res = await fetch(`${base}/`);
    assert.equal(res.status, 200);
    const csp = res.headers.get('content-security-policy') || '';
    assert.ok(csp.includes("default-src 'self'"));
    assert.ok(csp.includes("script-src 'self'"));
    assert.ok(!csp.includes("script-src 'self' 'unsafe-inline'"));
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    const html = await res.text();
    assert.ok(html.includes('神灯精灵'));
  });

  it('refuses traversal, dotfiles and the internal namespace', async () => {
    for (const p of [
      '/../../server/index.mjs',
      '/..%2f..%2fserver%2findex.mjs',
      '/assets/..%2f..%2fserver%2findex.mjs',
      '/.env',
      '/.git/config',
      '/__secvibe/token',
    ]) {
      const res = await fetch(`${base}${p}`);
      assert.ok([400, 404].includes(res.status), `${p} returned ${res.status}`);
    }
  });

  it('reports health without leaking configuration', async () => {
    const health = await fetch(`${base}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.upstream, 'openai');
    assert.equal(health.maxQuestions, 3);
    assert.ok(!JSON.stringify(health).toLowerCase().includes('key'));
    assert.ok(!JSON.stringify(health).includes('test-key-not-real'));
  });
});

describe('static build present', () => {
  it('serves the built bundle referenced by index.html', async () => {
    const html = await fetch(`${base}/`).then((r) => r.text());
    const match = /src="\.\/(assets\/index-[^"]+\.js)"/.exec(html);
    assert.ok(match, 'index.html must reference a built js bundle');
    const asset = await fetch(`${base}/${match[1]}`);
    assert.equal(asset.status, 200);
    assert.ok((asset.headers.get('content-type') || '').includes('javascript'));
    assert.ok((asset.headers.get('cache-control') || '').includes('immutable'));
  });
});
