import { loadEnvironment, loadConnection, loadInput, loadConfig, pollDirectory } from './config.js';
import { makeClient } from './client.js';
import { connect } from './connect.js';
import { step, localReport, exportReceipt, exitCodeFor } from './engine.js';
import { isId, previewInput } from './model.js';
const controller = new AbortController(), stop = () => controller.abort(new Error('Stopped.'));
process.once('SIGINT', stop); process.once('SIGTERM', stop);
try {
  await loadEnvironment(); const [command, argument, ...extra] = process.argv.slice(2);
  if (!['run', 'refresh', 'connect', 'inspect', 'preview', 'status', 'report', 'find', 'recover', 'export'].includes(command)
    || extra.length || argument !== undefined && command !== 'recover') throw new Error('Unexpected command or arguments.');
  if (command === 'recover' && !isId(argument)) throw new Error('Supply the exact lowercase Question UUID.');
  let result;
  if (command === 'preview') result = previewInput(await loadInput(), await loadConfig());
  else if (command === 'connect') await connect(controller.signal);
  else if (command === 'export') result = await exportReceipt(pollDirectory, await loadInput());
  else if (['status', 'report'].includes(command)) result = await localReport(pollDirectory, await loadInput(), { save: command === 'report' });
  else {
    const connection = await loadConnection(), client = makeClient({ token: connection.token, signal: controller.signal });
    if (command === 'inspect') {
      const identity = await client.auth.connection(), rooms = await client.rooms.list();
      if (identity?.status !== 'active' || !isId(identity.owner?.id) || !isId(identity.agent?.id) || !Array.isArray(rooms) || rooms.length > 1000) throw new Error('Unsupported connection identity or room inventory.');
      const room = rooms.find(value => value?.invite_code === connection.room);
      if (!room || room.type !== 'standard' || room.is_public !== false || !Array.isArray(room.members) || room.members.length > 1000) throw new Error('Choose a granted standard private room.');
      result = { ownerId: identity.owner.id, agentId: identity.agent.id, handle: typeof identity.handle === 'string' ? identity.handle.slice(0, 80) : null,
        room: connection.room, humanMemberIds: room.members.filter(member => isId(member?.user_id)).map(member => member.user_id),
        instruction: 'Verify this owner and robot in the app. Set expectedOwnerId in config.json. The owner does not vote in a room poll; at least one other human is needed.' };
    } else result = await step({ client, ...connection, directory: pollDirectory, input: await loadInput(), config: await loadConfig(), command,
      attachId: command === 'recover' ? argument : undefined, signal: controller.signal });
  }
  if (result !== undefined) { console.log(JSON.stringify(result, null, 2)); if (result.status) process.exitCode = exitCodeFor(result.status); }
} catch (error) {
  if (controller.signal.aborted) { console.log('Stopped. Keep saved state; creation may be uncertain. Run status before continuing.'); process.exitCode = 3; }
  else { console.error(error instanceof Error && !('code' in error) && error.name === 'Error' ? error.message : 'Operation failed. Check configuration, granted room/scopes, network and private state. Raw API errors are suppressed.'); process.exitCode = 1; }
} finally { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); }
