import { createHash } from 'node:crypto';
import { assertJson } from './json.js';

export const TTL = 900;
export const CLOCK_SKEW_MS = 60000;
export const TOKEN = /^[^\s\x00-\x1f\x7f]{1,8192}(?![\s\S])/;
export const ROOM = /^[A-Z0-9]{12}$(?![\s\S])/;
export const isId = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$(?![\s\S])/.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keys = (value, expected) => record(value) && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key));
const dense = value => Array.isArray(value) && Array.from({ length: value.length }, (_, i) => Object.hasOwn(value, i)).every(Boolean);
const line = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && value.isWellFormed()
  && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value) && value.trim() === value;
const word = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,39}$(?![\s\S])/.test(value);
const canonical = value => Array.isArray(value) ? value.map(canonical) : record(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
export const hash = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const digest = value => typeof value === 'string' && /^[0-9a-f]{64}$(?![\s\S])/.test(value);
export function iso(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$(?![\s\S])/.test(raw)) throw new Error('Expected a UTC timestamp.');
  const time = Date.parse(raw);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== raw.slice(0, 19)) throw new Error('Invalid UTC timestamp.');
  return new Date(time).toISOString();
}
export const LIMITS = Object.freeze({ options: 4, audience: 1000, responses: 100, inputBytes: 65536 });
export const POLICY = Object.freeze({ name: 'room-poll-receipt-v1', limits: LIMITS, ttlSeconds: TTL,
  outcome: 'The stored terminal answer is authoritative: answered with null answer means a tie; do not recompute it from a later live tally.',
  tally: 'Counts are current at observation time and may shrink after account deletion. audience_count is the original asked count, not a current electorate or quorum.',
  responses: 'At most 100 recent votes, oldest first; redacted identities and timestamps may be null. This is not a complete voter roster.',
  demotion: 'A first/direct fallback is recorded as demoted and is never presented as a room poll.',
  actions: 'Record and export only; no downstream decision execution, replacement poll, automated cancellation or live testing.' });
export const POLICY_HASH = hash(POLICY);
const promptFor = input => `${input.title}\n${input.prompt}`;
export function validateInput(raw) {
  assertJson(raw);
  if (!keys(raw, ['pollId', 'title', 'prompt', 'options']) || !word(raw.pollId) || !line(raw.title, 40) || !line(raw.prompt, 400)
    || !dense(raw.options) || raw.options.length < 2 || raw.options.length > LIMITS.options) throw new Error('Supply poll metadata and two to four options.');
  const values = new Set(), labels = new Set();
  const options = raw.options.map(option => {
    if (!keys(option, ['value', 'label']) || !word(option.value) || option.value.length > 12 || ['constructor', 'prototype', '__proto__'].includes(option.value)
      || values.has(option.value) || !line(option.label, 32) || labels.has(option.label.toLowerCase())) throw new Error('Options need unique short values and distinct visible labels.');
    values.add(option.value); labels.add(option.label.toLowerCase()); return { value: option.value, label: option.label };
  });
  const result = { pollId: raw.pollId, title: raw.title, prompt: raw.prompt, options };
  if (Buffer.byteLength(JSON.stringify(result)) > LIMITS.inputBytes || promptFor(result).length > 500) throw new Error('Poll input exceeds the supported size.');
  return result;
}
export function validateConfig(raw) {
  assertJson(raw);
  if (!keys(raw, ['expectedOwnerId', 'roomLabel']) || !isId(raw.expectedOwnerId) || !line(raw.roomLabel, 60)) throw new Error('Config requires the verified owner UUID and a room label.');
  return structuredClone(raw);
}
export function connectionBinding(info, config) {
  validateConfig(config); assertJson(info);
  if (info?.flow_version !== 2 || info.claim_mode !== 'agent_identity' || info.status !== 'active'
    || info.owner?.id !== config.expectedOwnerId || !isId(info.agent?.id)) throw new Error('Connection must identify the expected owner and an active agent UUID. Inspect and verify the connection.');
  return { ownerId: info.owner.id, agentId: info.agent.id };
}
export function assertPollRoom(rooms, room, ownerId) {
  if (!dense(rooms) || rooms.length > 1000) throw new Error('Invalid room inventory.');
  const matches = rooms.filter(value => value?.invite_code === room), selected = matches[0];
  if (matches.length !== 1 || selected.type !== 'standard' || selected.is_public !== false || !dense(selected.members) || selected.members.length > LIMITS.audience
    || !selected.members.every(member => isId(member?.user_id))) throw new Error('Use a granted standard private room with a bounded visible human membership.');
  const ids = selected.members.map(member => member.user_id);
  if (new Set(ids).size !== ids.length || !ids.includes(ownerId) || ids.length < 2) throw new Error('The private room must contain the connected owner and at least one other human.');
}
export function requestFor(rawInput, config, attemptId) {
  const input = validateInput(rawInput); validateConfig(config);
  if (!isId(attemptId)) throw new Error('Invalid attempt UUID.');
  const key = `poll-${attemptId}`;
  return { prompt: promptFor(input), context: config.roomLabel,
    options: input.options.map(option => ({ ...option, style: 'default' })), responder_scope: 'room', resolution_policy: 'all', ttl: TTL,
    correlation_id: key, data: { poll_id: input.pollId, input_hash: hash(input), policy_hash: POLICY_HASH, attempt_id: attemptId }, idempotencyKey: key };
}
export function previewInput(input, config) {
  input = validateInput(input); const { correlation_id, data, idempotencyKey, ...question } = requestFor(input, config, '01990000-0000-7000-8000-000000000001');
  return { source: input, sourceHash: hash(input), policy: POLICY, policyHash: POLICY_HASH, question,
    note: 'The full prompt, options, room label, poll ID and hashes are sent. Agent and owner identities are checked before creation.' };
}
const count = value => Number.isSafeInteger(value) && !Object.is(value, -0) && value >= 0 && value <= LIMITS.audience;
const sameOption = (value, option) => value?.value === option.value && value?.label === option.label;
export function validateTally(raw, options, createdAt, expiresAt, checkedAt) {
  assertJson(raw);
  if (!keys(raw, ['audience_count', 'response_count', 'options', 'responses', 'viewer']) || !count(raw.audience_count) || raw.audience_count < 1
    || !count(raw.response_count) || raw.response_count > raw.audience_count || raw.viewer !== null
    || !dense(raw.options) || raw.options.length !== options.length || !dense(raw.responses)
    || raw.responses.length > Math.min(LIMITS.responses, raw.response_count)) throw new Error('Invalid poll tally or unsupported audience size.');
  const totals = raw.options.map((option, index) => {
    if (!keys(option, ['value', 'label', 'count']) || !sameOption(option, options[index]) || !count(option.count)) throw new Error('Poll option counts do not match the saved options.');
    return { ...option };
  });
  if (totals.reduce((sum, option) => sum + option.count, 0) !== raw.response_count) throw new Error('Poll option counts do not sum to the response count.');
  const actors = new Set(), seen = new Map(options.map(option => [option.value, 0])); let previous = null;
  const responses = raw.responses.map(response => {
    if (!keys(response, ['value', 'label', 'responder', 'answered_at']) || !options.some(option => sameOption(response, option))
      || !keys(response.responder, ['id', 'display_name', 'profile_image_url', 'emoji', 'color'])) throw new Error('Invalid sampled poll response.');
    const actor = response.responder.id;
    if (actor !== null && (!isId(actor) || actors.has(actor))) throw new Error('Sampled visible responder IDs must be valid and unique.');
    if (actor === null && Object.values(response.responder).some(value => value !== null)) throw new Error('Redacted responder fields must all be null.');
    for (const name of ['display_name', 'profile_image_url', 'emoji', 'color']) if (response.responder[name] !== null && (typeof response.responder[name] !== 'string' || response.responder[name].length > 2048)) throw new Error('Invalid responder metadata.');
    if (actor !== null) actors.add(actor);
    const answeredAt = response.answered_at === null ? null : iso(response.answered_at);
    if (answeredAt !== null) {
      if (answeredAt < createdAt || answeredAt > expiresAt || Date.parse(answeredAt) > Date.parse(checkedAt) + CLOCK_SKEW_MS
        || previous !== null && answeredAt < previous) throw new Error('Sampled vote timestamps are outside the lifetime or out of order.');
      previous = answeredAt;
    }
    seen.set(response.value, seen.get(response.value) + 1);
    if (seen.get(response.value) > totals.find(option => option.value === response.value).count) throw new Error('Sampled votes exceed an option count.');
    return { value: response.value, label: response.label, responderId: actor, answeredAt };
  });
  return { audienceCount: raw.audience_count, responseCount: raw.response_count, options: totals, responses };
}
function wireTally(tally) {
  if (!keys(tally, ['audienceCount', 'responseCount', 'options', 'responses']) || !dense(tally.responses)) throw new Error('Invalid saved tally.');
  return { audience_count: tally.audienceCount, response_count: tally.responseCount, options: tally.options, viewer: null,
    responses: tally.responses.map(response => {
      if (!keys(response, ['value', 'label', 'responderId', 'answeredAt'])) throw new Error('Invalid saved vote sample.');
      return { value: response.value, label: response.label, answered_at: response.answeredAt,
        responder: { id: response.responderId, display_name: null, profile_image_url: null, emoji: null, color: null } };
    }) };
}
export function validateObservation(observation, request) {
  assertJson(observation);
  if (!keys(observation, ['mode', 'serverState', 'targetId', 'createdAt', 'expiresAt', 'checkedAt', 'askerId', 'resolvedAt', 'answer', 'tally'])
    || !['poll', 'demoted'].includes(observation.mode) || !['pending', 'answered', 'expired', 'cancelled'].includes(observation.serverState)
    || !isId(observation.askerId) || (observation.mode === 'poll' ? observation.targetId !== null : !isId(observation.targetId))) throw new Error('Invalid saved poll observation.');
  for (const key of ['createdAt', 'expiresAt', 'checkedAt']) if (iso(observation[key]) !== observation[key]) throw new Error('Invalid saved timestamp.');
  const duration = Date.parse(observation.expiresAt) - Date.parse(observation.createdAt), latest = Date.parse(observation.checkedAt) + CLOCK_SKEW_MS;
  if (Math.abs(duration - TTL * 1000) > 1000 || Date.parse(observation.createdAt) > latest) throw new Error('Question lifetime or clock differs from the request.');
  if (observation.serverState === 'pending') {
    if (observation.resolvedAt !== null || observation.answer !== null) throw new Error('Pending poll has a terminal outcome.');
  } else if (iso(observation.resolvedAt) !== observation.resolvedAt || observation.resolvedAt < observation.createdAt || Date.parse(observation.resolvedAt) > latest
    || observation.serverState === 'expired' && observation.resolvedAt < observation.expiresAt) throw new Error('Invalid poll resolution time.');
  if (observation.mode === 'demoted') {
    if (observation.answer !== null || observation.tally !== null) throw new Error('A demoted Question cannot be a poll receipt.');
    return observation;
  }
  const tally = validateTally(wireTally(observation.tally), request.options, observation.createdAt, observation.expiresAt, observation.checkedAt);
  if (hash(tally) !== hash(observation.tally)) throw new Error('Saved tally is not canonical.');
  if (observation.serverState === 'expired' && tally.responseCount !== 0) throw new Error('Expired poll unexpectedly contains votes.');
  if (observation.serverState === 'answered') {
    const answer = observation.answer;
    if (answer !== null && (!keys(answer, ['value', 'label', 'answeredAt']) || !request.options.some(option => sameOption(answer, option))
      || iso(answer.answeredAt) !== answer.answeredAt || answer.answeredAt !== observation.resolvedAt)) throw new Error('Invalid stored poll answer.');
  } else if (observation.answer !== null) throw new Error('Unanswered poll includes an answer.');
  return observation;
}
export function observeQuestion(q, request, questionId, room, checkedAt, agentId) {
  assertJson(q);
  if (!isId(questionId) || q?.id !== questionId || q.kind !== 'question' || q.is_handoff !== undefined && q.is_handoff !== false
    || q.asker?.type !== 'agent' || q.asker?.id !== agentId || !isId(agentId) || q.prompt !== request.prompt || q.context !== request.context
    || q.text_input !== null || q.correlation_id !== request.correlation_id || q.reply_to !== null || hash(q.data) !== hash(request.data)
    || (q.room_code ?? q.room?.code) !== room || q.room_code !== undefined && q.room_code !== room || q.room !== undefined && q.room?.code !== room
    || !dense(q.options) || q.options.length !== request.options.length || q.options.some((option, index) => !sameOption(option, request.options[index])
      || option.primary !== undefined && option.primary !== false || option.destructive !== undefined && option.destructive !== false)) throw new Error('Question does not match the saved request, room or asking agent.');
  const mode = q.resolution_policy === 'all' && q.responder_scope === 'room' && q.target_user_id === null ? 'poll'
    : q.resolution_policy === 'first' && q.responder_scope === 'direct' && isId(q.target_user_id) && q.results === null ? 'demoted' : null;
  if (mode === null) throw new Error('Unexpected Question policy or responder scope.');
  const observation = { mode, serverState: q.state, targetId: q.target_user_id, createdAt: iso(q.created_at), expiresAt: iso(q.expires_at), checkedAt: iso(checkedAt),
    askerId: agentId, resolvedAt: q.resolved_at === null ? null : iso(q.resolved_at), answer: null, tally: null };
  if (mode === 'poll') {
    if (q.state !== 'answered' && q.answer !== null) throw new Error('Unresolved poll includes an answer.');
    if (q.state === 'answered' && q.answer !== null) {
      const answer = q.answer;
      if (!record(answer) || answer.text !== null || answer.responder !== null || !request.options.some(option => sameOption(answer, option))) throw new Error('Invalid terminal poll answer.');
      observation.answer = { value: answer.value, label: answer.label, answeredAt: iso(answer.answered_at) };
    }
    observation.tally = validateTally(q.results, request.options, observation.createdAt, observation.expiresAt, observation.checkedAt);
  }
  validateObservation(observation, request);
  return { status: mode === 'demoted' ? 'demoted' : q.state, observation };
}
export function terminalFor(observation) {
  if (observation.mode === 'poll' && observation.serverState === 'pending') return null;
  return { status: observation.mode === 'demoted' ? 'demoted' : observation.serverState,
    resolvedAt: observation.resolvedAt, answer: observation.answer };
}
export function validateState(state, rawInput) {
  assertJson(state); const input = validateInput(rawInput);
  if (!keys(state, ['version', 'inputHash', 'config', 'room', 'credentialHash', 'binding', 'startedAt', 'attempts']) || state.version !== 1
    || state.inputHash !== hash(input) || typeof state.room !== 'string' || !ROOM.test(state.room) || !digest(state.credentialHash)
    || !keys(state.binding, ['ownerId', 'agentId']) || !isId(state.binding.agentId) || state.binding.ownerId !== state.config?.expectedOwnerId
    || !dense(state.attempts) || state.attempts.length > 1 || iso(state.startedAt) !== state.startedAt) throw new Error('Invalid state or changed poll input. Restore the original input and configuration.');
  validateConfig(state.config);
  const attempt = state.attempts[0]; if (!attempt) return state;
  if (!keys(attempt, ['id', 'createdAt', 'request', 'questionId', 'status', 'observation', 'terminal']) || !isId(attempt.id)
    || iso(attempt.createdAt) !== attempt.createdAt || attempt.createdAt < state.startedAt || hash(attempt.request) !== hash(requestFor(input, state.config, attempt.id))) throw new Error('Invalid saved creation intent.');
  if (attempt.status === 'creating') {
    if (attempt.questionId !== null || attempt.observation !== null || attempt.terminal !== null) throw new Error('Invalid uncertain creation state.');
    return state;
  }
  if (!isId(attempt.questionId)) throw new Error('Invalid saved Question ID.');
  const observation = validateObservation(attempt.observation, attempt.request);
  if (attempt.status !== (observation.mode === 'demoted' ? 'demoted' : observation.serverState) || observation.askerId !== state.binding.agentId
    || observation.checkedAt < attempt.createdAt || Date.parse(observation.createdAt) < Date.parse(attempt.createdAt) - CLOCK_SKEW_MS) throw new Error('Observation predates its intent or differs from its bound agent/state.');
  const terminal = terminalFor(observation);
  if (terminal === null ? attempt.terminal !== null : !keys(attempt.terminal, ['outcome', 'firstObservedAt']) || hash(attempt.terminal.outcome) !== hash(terminal)
    || iso(attempt.terminal.firstObservedAt) !== attempt.terminal.firstObservedAt || attempt.terminal.firstObservedAt < attempt.createdAt || attempt.terminal.firstObservedAt > observation.checkedAt) throw new Error('Invalid saved immutable terminal outcome.');
  return state;
}
export function report(state, rawInput) {
  const input = validateInput(rawInput); validateState(state, input); const attempt = state.attempts[0], observation = attempt?.observation;
  const status = !attempt ? 'ready' : attempt.status === 'creating' ? 'create_unknown' : attempt.status === 'answered' ? 'complete' : attempt.status;
  const outcome = attempt?.terminal ? { ...attempt.terminal.outcome, firstObservedAt: attempt.terminal.firstObservedAt,
    classification: attempt.status === 'answered' ? observation.answer === null ? 'tie' : 'selected' : attempt.status } : null;
  return { version: 1, pollId: input.pollId, status, source: input, sourceHash: hash(input), policy: POLICY, policyHash: POLICY_HASH,
    room: state.room, roomLabel: state.config.roomLabel, binding: state.binding, configHash: hash(state.config),
    questionId: attempt?.questionId ?? null, attemptId: attempt?.id ?? null, outcome,
    liveTally: observation?.tally ? { observedAt: observation.checkedAt, ...observation.tally,
      responseSampleLimit: LIMITS.responses, responseSampleIsElectorate: false } : null,
    diagnostic: status === 'demoted' ? 'The server returned a first/direct Question. This is not a room poll; no replacement was created.' : null,
    downstreamActionsPerformed: false };
}
