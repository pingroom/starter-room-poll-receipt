import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { acquireLock, readJson, atomicJson } from './storage.js';
import { validateInput, validateConfig, validateState, report, hash, ROOM, TOKEN, isId, iso, requestFor, observeQuestion, terminalFor, connectionBinding, assertPollRoom } from './model.js';

/** At most one create or exact-ID read per call. Creation intent is never retried automatically. */
export async function step({ client, directory, input: rawInput, config: rawConfig, token, room, command = 'run', attachId,
  now = () => new Date().toISOString(), signal, write = atomicJson }) {
  const input = validateInput(rawInput), config = validateConfig(rawConfig);
  if (typeof token !== 'string' || !TOKEN.test(token) || typeof room !== 'string' || !ROOM.test(room)) throw new Error('A complete connection is required.');
  if (!['run', 'refresh', 'recover', 'find'].includes(command) || attachId !== undefined && !isId(attachId)
    || command === 'recover' && !attachId || command !== 'recover' && attachId !== undefined) throw new Error('Invalid operation or Question UUID.');
  const release = await acquireLock(directory);
  try {
    signal?.throwIfAborted();
    let state = await readJson(join(directory, 'state.json'));
    if (state !== null) {
      validateState(state, input);
      if (state.credentialHash !== hash(token) || state.room !== room || hash(state.config) !== hash(config)) throw new Error('State belongs to another credential, room or configuration.');
    } else {
      if (command !== 'run') throw new Error('No existing poll session to recover or refresh.');
      const binding = connectionBinding(await client.auth.connection(), config);
      assertPollRoom(await client.rooms.list(), room, binding.ownerId);
      signal?.throwIfAborted();
      state = { version: 1, inputHash: hash(input), config, room, credentialHash: hash(token), binding, startedAt: iso(now()), attempts: [] };
      validateState(state, input); await write(directory, 'state.json', state);
    }
    const save = async next => { validateState(next, input); await write(directory, 'state.json', next); state = next; };
    const finish = () => report(state, input);
    let attempt = state.attempts[0];
    if (command === 'find') {
      if (attempt?.status !== 'creating') throw new Error('No uncertain creation needs an ID search.');
      const questions = await client.questions.list({ state: 'all' });
      if (!Array.isArray(questions) || questions.length > 200) throw new Error('Question list exceeds the bounded recent window.');
      const candidates = [];
      for (const question of questions) {
        try {
          const observed = observeQuestion(question, attempt.request, question.id, room, iso(now()), state.binding.agentId);
          if (Date.parse(observed.observation.createdAt) < Date.parse(attempt.createdAt) - 60000) continue;
          candidates.push({ id: question.id, state: question.state, mode: observed.observation.mode });
        } catch { /* An empty recent window never proves that creation failed. */ }
      }
      return { ...finish(), candidates };
    }
    if (command === 'recover' && !['creating', 'pending'].includes(attempt?.status)) throw new Error('No uncertain or pending poll to recover.');
    if (command === 'refresh' && (!attempt?.questionId || attempt.status === 'demoted')) throw new Error('Refresh requires a known room poll ID.');
    if (attempt?.status === 'creating' && command !== 'recover') return finish();
    if (attempt && !['creating', 'pending'].includes(attempt.status) && command !== 'refresh') return finish();
    let question;
    if (attempt) {
      if (attempt.questionId && attachId && attachId !== attempt.questionId) throw new Error('This session already tracks a different Question.');
      question = await client.questions.get(attempt.questionId ?? attachId);
    } else {
      assertPollRoom(await client.rooms.list(), room, state.binding.ownerId); signal?.throwIfAborted();
      const id = randomUUID();
      attempt = { id, createdAt: iso(now()), request: requestFor(input, config, id), questionId: null, status: 'creating', observation: null, terminal: null };
      await save({ ...state, attempts: [attempt] }); signal?.throwIfAborted();
      try { question = await client.questions.ask(room, attempt.request); }
      catch { return finish(); }
    }
    signal?.throwIfAborted();
    const expectedId = attempt.questionId ?? attachId ?? question?.id;
    const observed = observeQuestion(question, attempt.request, expectedId, room, iso(now()), state.binding.agentId);
    if (attempt.observation) {
      const before = attempt.observation, after = observed.observation;
      if (after.checkedAt < before.checkedAt) throw new Error('Observation time regressed. Check the local clock.');
      if (after.createdAt !== before.createdAt || after.expiresAt !== before.expiresAt || after.askerId !== before.askerId || after.mode !== before.mode
        || after.tally?.audienceCount !== before.tally?.audienceCount) throw new Error('Question identity, lifetime or original audience changed.');
      if (attempt.terminal && hash(attempt.terminal.outcome) !== hash(terminalFor(after))) throw new Error('The immutable terminal outcome changed; refusing the refresh.');
    }
    const terminal = terminalFor(observed.observation);
    attempt = { ...attempt, questionId: expectedId, ...observed,
      terminal: attempt.terminal ?? (terminal === null ? null : { outcome: terminal, firstObservedAt: observed.observation.checkedAt }) };
    await save({ ...state, attempts: [attempt] }); return finish();
  } finally { await release(); }
}
export async function localReport(directory, rawInput, { save = false } = {}) {
  const input = validateInput(rawInput), release = await acquireLock(directory);
  try {
    const state = await readJson(join(directory, 'state.json'));
    if (state === null) return { status: 'not_started' };
    const result = report(state, input); if (save) await atomicJson(directory, 'report.json', result); return result;
  } finally { await release(); }
}
export async function exportReceipt(directory, rawInput) {
  const input = validateInput(rawInput), release = await acquireLock(directory);
  try {
    const state = await readJson(join(directory, 'state.json'));
    if (state === null) throw new Error('No poll session exists.');
    const result = report(state, input); await atomicJson(directory, 'receipt.json', result); return result;
  } finally { await release(); }
}
export const exitCodeFor = status => status === 'complete' ? 0 : status === 'create_unknown' ? 4 : ['pending', 'ready', 'not_started'].includes(status) ? 3 : 2;
