// A fake Fiber node: a JSON-RPC HTTP server whose methods are plain functions.
// Every request is recorded so tests can check exactly what Tick sent.
import { createServer } from 'node:http';

export async function mockFiberNode(methods) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const request = JSON.parse(raw);
    calls.push(request);
    const handler = methods[request.method];
    let reply;
    if (!handler) {
      reply = { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: `Method not found: ${request.method}` } };
    } else {
      try {
        reply = { jsonrpc: '2.0', id: request.id, result: await handler(request.params?.[0], request) };
      } catch (err) {
        reply = { jsonrpc: '2.0', id: request.id, error: { code: -32000, message: err.message } };
      }
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(reply));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, calls, close: () => new Promise((resolve) => server.close(resolve)) };
}

// A controllable clock for meter tests.
export function fakeClock(start = 1_700_000_000_000) {
  let now = start;
  return { now: () => now, advance: (seconds) => { now += seconds * 1000; } };
}
