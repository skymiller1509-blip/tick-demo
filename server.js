// Tick server: serves the web app and a small JSON API.
// TICK_MODE=mock (default) needs nothing else. TICK_MODE=live talks to two Fiber nodes.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LivePayer, MockPayer } from './lib/payers.js';
import { Sessions } from './lib/sessions.js';

const PUBLIC_DIR = fileURLToPath(new URL('./public/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

export function configFromEnv(env = process.env) {
  return {
    port: Number(env.PORT || 3000),
    mode: env.TICK_MODE === 'live' ? 'live' : 'mock',
    tickSeconds: Number(env.TICK_SECONDS || 10),
    clientRpc: env.CLIENT_FIBER_RPC || 'http://127.0.0.1:8227',
    expertRpc: env.EXPERT_FIBER_RPC || 'http://127.0.0.1:8237',
    payMode: env.TICK_PAY_MODE === 'keysend' ? 'keysend' : 'invoice',
    currency: env.FIBER_CURRENCY || 'Fibt',
    mockBalanceCkb: env.MOCK_BALANCE_CKB || '200',
    videoDomain: env.VIDEO_DOMAIN ?? 'meet.jit.si',
  };
}

export function createApp(config, payer) {
  payer ??= config.mode === 'live'
    ? new LivePayer({ clientRpc: config.clientRpc, expertRpc: config.expertRpc, mode: config.payMode, currency: config.currency })
    : new MockPayer({ balanceCkb: config.mockBalanceCkb });
  const sessions = new Sessions({ payer, tickSeconds: config.tickSeconds });

  async function api(req, res, url, body) {
    const parts = url.pathname.split('/').filter(Boolean); // ['api', 'sessions', id, action]
    if (req.method === 'GET' && url.pathname === '/api/config') {
      return { mode: config.mode, payMode: config.mode === 'live' ? config.payMode : 'mock', tickSeconds: config.tickSeconds, videoDomain: config.videoDomain };
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions') {
      const session = sessions.create(body);
      return sessions.view(session.id);
    }
    if (parts[1] === 'sessions' && parts[2]) {
      const id = parts[2];
      const action = parts[3];
      if (req.method === 'GET' && !action) {
        const role = url.searchParams.get('as');
        if (role === 'expert' || role === 'client') sessions.seen(id, role);
        return sessions.view(id);
      }
      if (req.method === 'POST' && action === 'join') await sessions.join(id, body.role);
      else if (req.method === 'POST' && action === 'hangup') await sessions.hangup(id, body.role);
      else if (req.method === 'POST' && action === 'resume') sessions.resume(id);
      else return null;
      return sessions.view(id);
    }
    if (req.method === 'POST' && url.pathname === '/api/mock/fail-next' && config.mode === 'mock') {
      payer.failNext = true;
      return { ok: true };
    }
    return null;
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname.startsWith('/api/')) {
        const body = req.method === 'POST' ? await readJson(req) : {};
        const result = await api(req, res, url, body);
        if (result === null) return send(res, 404, { error: 'Not found' });
        return send(res, 200, result);
      }
      return await serveStatic(res, url.pathname);
    } catch (err) {
      const status = err.message === 'Session not found' ? 404 : 400;
      return send(res, status, { error: err.message });
    }
  }

  return { handler, sessions, payer };
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 10_000) throw new Error('Request too large');
  }
  return raw ? JSON.parse(raw) : {};
}

function send(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

async function serveStatic(res, pathname) {
  const file = normalize(join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname));
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'Forbidden' });
  try {
    const content = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream' });
    res.end(content);
  } catch {
    send(res, 404, { error: 'Not found' });
  }
}

// Start only when run directly (tests import createApp instead).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const config = configFromEnv();
  const { handler, sessions, payer } = createApp(config);
  if (config.mode === 'live') {
    const info = await payer.info().catch((err) => {
      console.error(`Cannot reach Fiber nodes: ${err.message}`);
      process.exit(1);
    });
    console.log(`LIVE mode (${config.payMode}). Client node ${info.clientPubkey} -> expert node ${info.expertPubkey}`);
  } else {
    console.log('MOCK mode: no Fiber node, payments are simulated.');
  }
  setInterval(() => sessions.tickDue().catch((err) => console.error(err)), 1000);
  createServer(handler).listen(config.port, () => console.log(`Tick on http://localhost:${config.port}`));
}
