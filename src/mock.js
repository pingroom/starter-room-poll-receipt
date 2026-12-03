import assert from 'node:assert/strict';
import { makeClient, API } from './client.js';
export const ROOM_CODE = 'DEMO12345678';
export const OWNER = '11111111-1111-4111-8111-111111111111';
export const OTHER = '22222222-2222-4222-8222-222222222222';
export const ASKER = '33333333-3333-4333-8333-333333333333';
export const CONFIG = { expectedOwnerId: OWNER, roomLabel: 'Planning team' };
export const id = number => `01990000-0000-7000-8000-${String(number).padStart(12, '0')}`;
export const responder = actor => ({ id: actor, display_name: null, profile_image_url: null, emoji: null, color: null });
export function mockApi(now) {
  const questions = new Map(), calls = [], controls = { loseNext: false, malformedNext: false, readError: false, demote: false, audience: 3 };
  const identity = { flow_version: 2, claim_mode: 'agent_identity', status: 'active', agent: { id: ASKER }, owner: { id: OWNER, name: 'Demo owner' }, handle: '@demo' };
  const rooms = [{ invite_code: ROOM_CODE, type: 'standard', is_public: false, members: [{ user_id: OWNER }, { user_id: OTHER }, { user_id: id(20) }, { user_id: id(21) }] }];
  const client = makeClient({ token: 'offline-fixture-token', fetchImpl: async (rawUrl, init) => {
    const url = new URL(rawUrl); assert.equal(url.origin, API); assert.equal(init.redirect, 'manual');
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer offline-fixture-token');
    const body = init.body === undefined ? null : JSON.parse(init.body); calls.push({ method: init.method, path: url.pathname, body });
    if (init.method === 'GET' && url.pathname === '/api/agent/connection') return Response.json(identity);
    if (init.method === 'GET' && url.pathname === '/api/agent/rooms') return Response.json(rooms);
    if (init.method === 'POST' && url.pathname === `/api/agent/rooms/${ROOM_CODE}/questions`) {
      assert.equal(new Headers(init.headers).get('idempotency-key'), body.correlation_id);
      assert.equal(body.resolution_policy, 'all'); assert.equal(body.responder_scope, 'room'); assert.equal(body.target_user_id, undefined);
      assert.equal(body.ttl, 900); assert.ok(body.options.length >= 2 && body.options.length <= 4); assert.equal(body.text_input, undefined);
      const questionId = id(questions.size + 1);
      const q = { id: questionId, kind: 'question', is_handoff: false, prompt: body.prompt, context: body.context,
        options: body.options.map(({ value, label }) => ({ value, label, primary: false, destructive: false })), text_input: null,
        responder_scope: 'room', target_user_id: null, resolution_policy: 'all', state: 'pending', answer: null,
        results: { audience_count: controls.audience, response_count: 0, options: body.options.map(({ value, label }) => ({ value, label, count: 0 })), responses: [], viewer: null },
        expires_at: new Date(Date.parse(now()) + 900000).toISOString(), resolved_at: null, correlation_id: body.correlation_id,
        reply_to: null, data: body.data, created_at: now(), room_code: ROOM_CODE, room: { code: ROOM_CODE }, asker: { type: 'agent', id: ASKER } };
      if (controls.demote) Object.assign(q, { responder_scope: 'direct', target_user_id: OWNER, resolution_policy: 'first', results: null });
      questions.set(questionId, q);
      if (controls.loseNext) { controls.loseNext = false; throw new Error('Simulated lost response after creation.'); }
      if (controls.malformedNext) { controls.malformedNext = false; return Response.json({ id: questionId }); }
      return Response.json(q, { status: 201 });
    }
    if (init.method === 'GET' && url.pathname === '/api/agent/questions') {
      assert.equal(url.searchParams.get('state'), 'all'); return Response.json({ questions: [...questions.values()] });
    }
    const questionId = url.pathname.slice('/api/agent/questions/'.length);
    if (init.method === 'GET' && questions.has(questionId)) {
      if (controls.readError) return Response.json({ code: 'unavailable' }, { status: 503 });
      return Response.json(questions.get(questionId));
    }
    throw new Error('Unexpected mock API request.');
  } });
  return { client, questions, calls, controls, rooms, identity,
    tally(questionId, counts) {
      const q = questions.get(questionId); q.results.response_count = counts.reduce((a, b) => a + b, 0);
      q.results.options.forEach((option, index) => { option.count = counts[index]; }); q.results.responses = [];
    },
    answer(questionId, value) {
      const q = questions.get(questionId), option = q.options.find(option => option.value === value);
      q.state = 'answered'; q.resolved_at = now(); q.answer = value === null ? null : { value, label: option?.label, text: null, responder: null, answered_at: now() };
    },
    terminal(questionId, state) { const q = questions.get(questionId); q.state = state; q.answer = null; q.resolved_at = now(); },
  };
}
