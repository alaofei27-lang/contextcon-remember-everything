'use strict';

// Real Meko client, built from the official docs (docs.mekodata.ai,
// checked 2026-12-29). Documented facts this code relies on:
// - REST base https://api.mekodata.ai/api/v1, GET /health needs no key.
// - Every request needs a User-Agent; authenticated calls use Bearer.
// - Memory add/search live on MCP (https://mcp.mekodata.ai/mcp), not REST.
// - POST /promote-memories is IRREVERSIBLE; REST has no single-memory
//   delete — physical deletion is DELETE /datapacks/{id} (permanent, the
//   creation slot is not refunded, the last datapack cannot be deleted).
// This client has NOT been verified against the live service yet (no key).
// Nothing here retries writes: a timed-out write may already have landed.

const DEFAULT_BASE = 'https://api.mekodata.ai/api/v1';
const DEFAULT_MCP = 'https://mcp.mekodata.ai/mcp';
const USER_AGENT = 'party-memory-datapack/0.1 (ContextCon)';
const MAX_BODY_BYTES = 1_000_000; // a tools/list is far smaller; cap memory

// The Bearer key must never travel in plaintext to a misconfigured host,
// and never hide behind URL userinfo ("https://127.0.0.1@evil.example"
// looks local but is not). https is always fine; http is loopback-only
// so local mock-server tests still work. 0.0.0.0 is NOT loopback and is
// refused over http. URL parsing normalizes case, decimal IPs
// (2130706433 -> 127.0.0.1) and IPv4-mapped IPv6 before we check.
function isLoopbackHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();
  if (host === 'localhost' || host === '::1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true; // 127.0.0.0/8
  if (/^::ffff:7f[0-9a-f]{2}:/.test(host)) return true; // mapped 127.0.0.0/8
  return false;
}

function validateUrl(raw, name) {
  let url;
  try { url = new URL(raw); } catch { throw new Error(`${name} is not a valid URL`); }
  if (url.username || url.password) throw new Error(`${name} must not contain userinfo`);
  if (url.search || url.hash) throw new Error(`${name} must not contain query/fragment`);
  if (url.protocol === 'https:') return raw.replace(/\/$/, '');
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return raw.replace(/\/$/, '');
  throw new Error(`${name} must be https (http only for loopback mock tests); refusing to send the API key in plaintext`);
}

class MekoClient {
  constructor({ apiKey = '', baseUrl = DEFAULT_BASE, mcpUrl = DEFAULT_MCP, fetchImpl = fetch, timeoutMs = 15000 } = {}) {
    if (apiKey && /\s/.test(apiKey)) throw new Error('MEKO_API_KEY contains whitespace; refusing malformed key');
    this.apiKey = apiKey;
    this.baseUrl = validateUrl(baseUrl, 'baseUrl');
    this.mcpUrl = validateUrl(mcpUrl, 'mcpUrl');
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.mcpSessionId = null; // server-issued; held in memory only, never logged/returned
    this.rpcId = 0;
  }

  redact(text) {
    const s = String(text);
    return this.apiKey ? s.split(this.apiKey).join('[redacted]') : s;
  }

  // Deep-redact a parsed payload. Redacting only the raw text left the
  // parsed json/rpc untouched: a server error echoing the key ("bad key
  // sk-...") handed it straight back to callers and into logs/reports.
  // Keys are redacted too, not just string values.
  redactDeep(value) {
    if (typeof value === 'string') return this.redact(value);
    if (Array.isArray(value)) return value.map((v) => this.redactDeep(v));
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [this.redact(k), this.redactDeep(v)]));
    }
    return value;
  }

  // Bounded body read: res.text() buffers without limit, so a broken or
  // hostile endpoint could exhaust memory before redaction ever runs.
  // Streams when possible and stops at the cap; an over-cap body is
  // reported truncated and never parsed as JSON.
  async readBody(res) {
    if (res.body && typeof res.body.getReader === 'function') {
      const reader = res.body.getReader();
      const chunks = [];
      let total = 0;
      let truncated = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) { truncated = true; await reader.cancel().catch(() => {}); break; }
        chunks.push(value);
      }
      const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      return { text: buf.toString('utf8'), truncated };
    }
    const text = await res.text();
    return { text: text.slice(0, MAX_BODY_BYTES), truncated: text.length > MAX_BODY_BYTES };
  }

  // A fetch failure must not smuggle the key out in its message.
  async safeFetch(url, options) {
    try {
      return await this.fetchImpl(url, options);
    } catch (e) {
      if (this.apiKey && e && typeof e.message === 'string' && e.message.includes(this.apiKey)) {
        throw new Error(this.redact(e.message));
      }
      throw e;
    }
  }

  async request(method, path, { body, auth = true } = {}) {
    if (auth && !this.apiKey) throw new Error('MEKO_API_KEY not configured; refusing authenticated call');
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
    if (auth) headers.Authorization = `Bearer ${this.apiKey}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await this.safeFetch(this.baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'error', // never follow a redirect with the key attached
    });
    const { text, truncated } = await this.readBody(res);
    let json = null;
    if (!truncated) { try { json = JSON.parse(text); } catch { /* keep raw text */ } }
    return { status: res.status, ok: res.ok, json: this.redactDeep(json), truncated, text: this.redact(text).slice(0, 2000) };
  }

  health() { return this.request('GET', '/health', { auth: false }); }
  listDatapacks() { return this.request('GET', '/datapacks'); }
  createDatapack(name) {
    if (!name || name.length < 3 || name.length > 60) throw new Error('datapack name must be 3-60 chars');
    return this.request('POST', '/datapacks', { body: { name } });
  }
  listPendingMemories() { return this.request('GET', '/memories?scope=learnings'); }
  // IRREVERSIBLE per official docs. Callers must pass an explicit payload
  // built from synthetic demo data only; the verify script never calls this.
  promoteMemories(payload) {
    if (!payload || typeof payload !== 'object') throw new Error('promote payload required');
    return this.request('POST', '/promote-memories', { body: payload });
  }

  // Physical deletion, guarded fail-closed (Kimi/Qwen critique 2026-12-29):
  // only the recorded demo pack, only with explicit confirmation, and only
  // when a fresh list proves it exists and is not the last datapack.
  async deleteDemoDatapack(id, { recordedDemoId, confirm } = {}) {
    if (!id || id !== recordedDemoId) throw new Error('refusing delete: id does not match recorded demo datapack id');
    if (confirm !== true) throw new Error('refusing delete: explicit confirm:true required');
    const list = await this.listDatapacks();
    if (!list.ok || !list.json) throw new Error(`refusing delete: cannot list datapacks to verify safety (status ${list.status})`);
    const packs = Array.isArray(list.json) ? list.json : list.json.datapacks || list.json.data || [];
    if (!Array.isArray(packs) || packs.length <= 1) throw new Error('refusing delete: cannot prove this is not the last datapack');
    if (!packs.some((p) => String(p.id ?? p.datapack_id) === String(id))) throw new Error('refusing delete: demo id not found in datapack list');
    return this.request('DELETE', `/datapacks/${encodeURIComponent(id)}`);
  }

  async mcpCall(method, params) {
    if (!this.apiKey) throw new Error('MEKO_API_KEY not configured; refusing MCP call');
    const headers = {
      'User-Agent': USER_AGENT,
      Authorization: `Bearer ${this.apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (this.mcpSessionId) headers['Mcp-Session-Id'] = this.mcpSessionId;
    const res = await this.safeFetch(this.mcpUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this.rpcId, method, params }),
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: 'error',
    });
    const session = res.headers.get('mcp-session-id');
    if (session) this.mcpSessionId = session;
    const { text, truncated } = await this.readBody(res);
    return { status: res.status, ok: res.ok, rpc: truncated ? null : this.redactDeep(parseRpc(text)), truncated, text: this.redact(text).slice(0, 2000) };
  }

  mcpInitialize() {
    return this.mcpCall('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'party-memory-datapack', version: '0.1.0' },
    });
  }
  // Discover the real tool schemas instead of guessing memory_add params.
  mcpListTools() { return this.mcpCall('tools/list', {}); }
}

// MCP streamable HTTP may answer plain JSON or SSE frames.
function parseRpc(text) {
  try { return JSON.parse(text); } catch { /* try SSE */ }
  for (const line of String(text).split('\n')) {
    if (line.startsWith('data:')) {
      try { return JSON.parse(line.slice(5).trim()); } catch { /* next frame */ }
    }
  }
  return null;
}

module.exports = { MekoClient, parseRpc, DEFAULT_BASE, DEFAULT_MCP, USER_AGENT };
