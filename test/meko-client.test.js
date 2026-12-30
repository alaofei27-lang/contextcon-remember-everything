'use strict';
// Local mock-server tests for the real Meko client. These prove request
// shape and guard behaviour only — a green mock is NOT live verification.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { MekoClient, parseRpc } = require('../src/meko-client.js');

const seen = [];
let packs = [{ id: 'demo-1' }, { id: 'keep-1' }];
let server; let base;

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body });
      const json = (code, obj, extra = {}) => {
        res.writeHead(code, { 'Content-Type': 'application/json', ...extra });
        res.end(JSON.stringify(obj));
      };
      if (req.url === '/api/v1/health') return json(200, { ok: true });
      if (req.url === '/api/v1/datapacks' && req.method === 'GET') return json(200, packs);
      if (req.url === '/api/v1/datapacks' && req.method === 'POST') return json(201, { id: 'demo-1' });
      if (req.url.startsWith('/api/v1/datapacks/') && req.method === 'DELETE') return json(202, { deleting: true });
      if (req.url === '/mcp') {
        const rpc = JSON.parse(body);
        if (rpc.method === 'initialize') {
          return json(200, { jsonrpc: '2.0', id: rpc.id, result: { protocolVersion: '2025-03-26' } }, { 'Mcp-Session-Id': 'sess-1' });
        }
        // tools/list answered as SSE to prove both framings parse.
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        return res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { tools: [{ name: 'memory_add', inputSchema: { required: ['datapack_id'] } }] } })}\n\n`);
      }
      return json(404, { error: 'nope' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const client = () => new MekoClient({ apiKey: 'test-key-123', baseUrl: `${base}/api/v1`, mcpUrl: `${base}/mcp` });

test('health sends User-Agent and no Authorization', async () => {
  const r = await client().health();
  assert.strictEqual(r.ok, true);
  const req = seen.at(-1);
  assert.ok(req.headers['user-agent'].includes('party-memory-datapack'));
  assert.strictEqual(req.headers.authorization, undefined);
});

test('authenticated calls send Bearer; missing key refuses before any request', async () => {
  await client().createDatapack('party-memory-demo');
  assert.strictEqual(seen.at(-1).headers.authorization, 'Bearer test-key-123');
  const beforeCount = seen.length;
  await assert.rejects(() => new MekoClient({ baseUrl: `${base}/api/v1` }).listDatapacks(), /not configured/);
  assert.strictEqual(seen.length, beforeCount);
});

test('delete guard: wrong id, no confirm, and last-pack all refuse', async () => {
  const c = client();
  await assert.rejects(() => c.deleteDemoDatapack('keep-1', { recordedDemoId: 'demo-1', confirm: true }), /does not match/);
  await assert.rejects(() => c.deleteDemoDatapack('demo-1', { recordedDemoId: 'demo-1' }), /confirm/);
  packs = [{ id: 'demo-1' }];
  await assert.rejects(() => c.deleteDemoDatapack('demo-1', { recordedDemoId: 'demo-1', confirm: true }), /last datapack/);
  packs = [{ id: 'demo-1' }, { id: 'keep-1' }];
  const r = await c.deleteDemoDatapack('demo-1', { recordedDemoId: 'demo-1', confirm: true });
  assert.strictEqual(r.status, 202);
});

test('MCP initialize captures session; tools/list parses SSE and reuses it', async () => {
  const c = client();
  const init = await c.mcpInitialize();
  assert.strictEqual(init.rpc.result.protocolVersion, '2025-03-26');
  const tools = await c.mcpListTools();
  assert.strictEqual(tools.rpc.result.tools[0].name, 'memory_add');
  assert.strictEqual(seen.at(-1).headers['mcp-session-id'], 'sess-1');
  assert.strictEqual(parseRpc('not json'), null);
});

test('api key never survives into returned text (redaction)', async () => {
  const c = client();
  assert.strictEqual(c.redact('leaked test-key-123 here'), 'leaked [redacted] here');
});

// Regression: redaction used to cover only `text`; the parsed json/rpc
// handed an echoed key straight back to callers (and into logs).
test('echoed key is deep-redacted from json and rpc, values and keys', async () => {
  const fake = async () => ({
    status: 401, ok: false, headers: { get: () => null },
    text: async () => JSON.stringify({ error: 'bad key test-key-123', 'test-key-123': ['Bearer test-key-123'], id: 'demo-1' }),
  });
  const c = new MekoClient({ apiKey: 'test-key-123', baseUrl: 'https://api.example.test/v1', mcpUrl: 'https://mcp.example.test/mcp', fetchImpl: fake });
  const r = await c.listDatapacks();
  assert.ok(!JSON.stringify(r.json).includes('test-key-123'));
  assert.strictEqual(r.json.id, 'demo-1'); // normal ids untouched
  const m = await c.mcpListTools();
  assert.ok(!JSON.stringify(m.rpc).includes('test-key-123'));
});

test('key travels only over https or loopback http; userinfo refused', () => {
  const mk = (baseUrl) => () => new MekoClient({ apiKey: 'k', baseUrl });
  assert.throws(mk('http://evil.example/v1'), /https/);
  assert.throws(mk('http://localhost.evil.example/v1'), /https/);
  assert.throws(mk('http://127.0.0.1@evil.example/v1'), /userinfo/);
  assert.throws(mk('https://user:pass@api.example.test/v1'), /userinfo/);
  assert.throws(mk('http://0.0.0.0:8080/v1'), /https/); // 0.0.0.0 is not loopback
  assert.doesNotThrow(mk('https://api.mekodata.ai/api/v1'));
  assert.doesNotThrow(mk('http://127.0.0.1:8080/v1'));
  assert.doesNotThrow(mk('http://127.1.2.3:8080/v1'));
  assert.doesNotThrow(mk('http://LOCALHOST:8080/v1'));
  assert.doesNotThrow(mk('http://[::1]:8080/v1'));
  assert.throws(() => new MekoClient({ apiKey: 'k', mcpUrl: 'http://evil.example/mcp' }), /https/);
  assert.throws(() => new MekoClient({ apiKey: 'bad key' }), /whitespace/);
});

test('oversized body is truncated, never parsed; fetch errors cannot leak key', async () => {
  const big = async () => ({
    status: 200, ok: true, headers: { get: () => null },
    text: async () => JSON.stringify({ blob: 'x'.repeat(1_100_000) }),
  });
  const c = new MekoClient({ apiKey: 'test-key-123', baseUrl: 'https://api.example.test/v1', fetchImpl: big });
  const r = await c.listDatapacks();
  assert.strictEqual(r.truncated, true);
  assert.strictEqual(r.json, null);
  const boom = new MekoClient({
    apiKey: 'test-key-123', baseUrl: 'https://api.example.test/v1',
    fetchImpl: async () => { throw new Error('dial failed for test-key-123'); },
  });
  await assert.rejects(() => boom.listDatapacks(), (e) => !e.message.includes('test-key-123'));
});
