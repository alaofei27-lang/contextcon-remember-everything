'use strict';
// Meko live-verification runner. Default is READ-ONLY: health, datapack
// list, MCP initialize + tools/list (schema discovery, no guessed params).
// It never promotes (irreversible) and never deletes (separate guarded
// manual step). --write-demo creates ONE demo datapack only when
// MEKO_DEMO_DATAPACK_ID is unset, then prints the id to record and reuse —
// creation slots are not refunded, so never create in a loop.
//
// Usage: MEKO_API_KEY=... node scripts/meko-verify.js [--write-demo]
const { MekoClient } = require('../src/meko-client');

async function main() {
  const writeDemo = process.argv.includes('--write-demo');
  const client = new MekoClient({ apiKey: process.env.MEKO_API_KEY || '' });
  const report = { at: new Date().toISOString(), mode: writeDemo ? 'write-demo' : 'read-only', steps: [] };
  const step = (name, r) => report.steps.push({ name, status: r.status, ok: r.ok });

  const health = await client.health();
  step('GET /health (no key)', health);
  if (!health.ok) { console.log(JSON.stringify(report, null, 2)); process.exit(1); }

  if (!process.env.MEKO_API_KEY) {
    report.note = 'MEKO_API_KEY not set: health only. Set the key (secure entry, never in repo/chat) and rerun.';
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  const packs = await client.listDatapacks();
  step('GET /datapacks', packs);
  report.datapackCount = packs.json
    ? (Array.isArray(packs.json) ? packs.json.length : (packs.json.datapacks || packs.json.data || []).length)
    : null;

  const init = await client.mcpInitialize();
  step('MCP initialize', init);
  const tools = await client.mcpListTools();
  step('MCP tools/list', tools);
  const toolList = tools.rpc?.result?.tools || [];
  report.mcpTools = toolList.map((t) => ({ name: t.name, required: t.inputSchema?.required || [] }));

  if (writeDemo) {
    if (process.env.MEKO_DEMO_DATAPACK_ID) {
      report.demoDatapack = `reusing recorded ${process.env.MEKO_DEMO_DATAPACK_ID} (no new slot burned)`;
    } else {
      const created = await client.createDatapack(`party-memory-demo-${new Date().toISOString().slice(0, 10)}`);
      step('POST /datapacks (demo, once)', created);
      report.demoDatapack = created.json?.id || created.json?.datapack_id || created.text;
      report.note = 'Record the demo datapack id as MEKO_DEMO_DATAPACK_ID and reuse it; slots are not refunded.';
    }
  }

  console.log(JSON.stringify(report, null, 2));
  if (report.steps.some((s) => !s.ok)) process.exit(1);
}

main().catch((e) => { console.error('verify failed:', e.message); process.exit(1); });
