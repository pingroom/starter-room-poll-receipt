import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { step, exportReceipt } from './engine.js';
import { readJson } from './storage.js';
import { mockApi, CONFIG, ROOM_CODE, id } from './mock.js';
const input = await readJson(new URL('../examples/poll.json', import.meta.url), 65536);
for (const scenario of ['selected-with-later-tally', 'tie', 'lost-response-recovery']) {
  const directory = await mkdtemp(join(tmpdir(), 'poll-demo-'));
  try {
    const clock = { value: '2026-01-01T09:00:00.000Z' }, now = () => clock.value, api = mockApi(now);
    const options = { client: api.client, directory, input, config: CONFIG, token: 'offline-fixture-token', room: ROOM_CODE, now };
    if (scenario === 'lost-response-recovery') api.controls.loseNext = true;
    const first = await step(options); assert.equal(first.status, scenario === 'lost-response-recovery' ? 'create_unknown' : 'pending');
    clock.value = '2026-01-01T09:01:00.000Z'; api.tally(id(1), scenario === 'tie' ? [1, 1, 0] : [2, 1, 0]); api.answer(id(1), scenario === 'tie' ? null : 'gardens');
    const result = await step({ ...options, ...(scenario === 'lost-response-recovery' ? { command: 'recover', attachId: id(1) } : {}) }); assert.equal(result.status, 'complete');
    if (scenario === 'selected-with-later-tally') {
      api.tally(id(1), [0, 1, 0]); clock.value = '2026-01-01T09:02:00.000Z';
      const refreshed = await step({ ...options, command: 'refresh' }); assert.equal(refreshed.outcome.answer.value, 'gardens'); assert.equal(refreshed.liveTally.options[0].count, 0);
    }
    const receipt = await exportReceipt(directory, input); assert.equal(api.calls.filter(call => call.method === 'POST').length, 1);
    console.log(JSON.stringify({ scenario, status: receipt.status, outcome: receipt.outcome, observedAt: receipt.liveTally.observedAt, counts: receipt.liveTally.options }, null, 2));
  } finally { await rm(directory, { recursive: true, force: true }); }
}
