import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_ROUTE_PREFIX, handleChatApi, projectEvents } from '../src/application/chat-api.js';

const SID = 'session:abc123';

function deps(prompt?: { send: (text: string) => Promise<{ ok: boolean; error?: string }> }) {
  return { promptFor: (id: string) => (id === SID ? prompt : undefined) };
}

test('chat api: the route sits under the plugin prefix', () => {
  assert.equal(CHAT_ROUTE_PREFIX, '/api/v1/aikb/chat');
});

test('chat api: a question reaches the conversation as one user message', async () => {
  const sent: string[] = [];
  const res = await handleChatApi({ method: 'POST', pathname: '/send' }, JSON.stringify({ sessionId: SID, text: '  这颗芯片的静态电流是多少  ' }), deps({
    send: async (text) => { sent.push(text); return { ok: true }; },
  }));
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true });
  assert.deepEqual(sent, ['这颗芯片的静态电流是多少'], 'surrounding whitespace must not become part of the message');
});

test('chat api: a conversation that is not open says so instead of dropping the words', async () => {
  const res = await handleChatApi({ method: 'POST', pathname: '/send' }, JSON.stringify({ sessionId: SID, text: 'x' }), deps());
  assert.equal(res.status, 503);
  assert.equal((res.body as any).error.code, 'kb.chat.unavailable');
  assert.match((res.body as any).error.message, /switch to it once/);
});

test('chat api: a miss names the half that is missing instead of blaming the conversation', async () => {
  const noAgents = await handleChatApi(
    { method: 'POST', pathname: '/send' },
    JSON.stringify({ sessionId: SID, text: 'x' }),
    { promptFor: () => ({ miss: 'This build cannot reach the host agent registry (no agents service)' }) },
  );
  assert.equal(noAgents.status, 503);
  assert.equal((noAgents.body as any).error.code, 'kb.chat.unavailable');
  assert.match((noAgents.body as any).error.message, /no agents service/, 'the reader is told which registry failed, not that the conversation is closed');

  const noLog = await handleChatApi(
    { method: 'GET', pathname: '/events', query: '?sessionId=' + encodeURIComponent(SID) },
    '',
    { ...deps(), eventsFor: () => ({ miss: 'No live conversation matches ' + SID }) },
  );
  assert.equal(noLog.status, 503);
  assert.equal((noLog.body as any).error.code, 'kb.chat.unbound');
  assert.match((noLog.body as any).error.message, /No live conversation matches/);
});

test('chat api: a refused message is reported with its reason', async () => {
  const res = await handleChatApi({ method: 'POST', pathname: '/send' }, JSON.stringify({ sessionId: SID, text: 'x' }), deps({
    send: async () => ({ ok: false, error: 'turn is finishing' }),
  }));
  assert.equal(res.status, 409);
  assert.match((res.body as any).error.message, /turn is finishing/);
});

test('chat api: only /send and /events are served, each by one method', async () => {
  const unknown = await handleChatApi({ method: 'POST', pathname: '/pending' }, '{}', deps());
  assert.equal(unknown.status, 404);
  const wrongMethod = await handleChatApi({ method: 'GET', pathname: '/send' }, '', deps());
  assert.equal(wrongMethod.status, 405);
});

test('chat api: malformed input is refused before the conversation sees it', async () => {
  const badJson = await handleChatApi({ method: 'POST', pathname: '/send' }, '{', deps());
  assert.equal(badJson.status, 400);
  const empty = await handleChatApi({ method: 'POST', pathname: '/send' }, JSON.stringify({ sessionId: SID, text: '   ' }), deps());
  assert.equal(empty.status, 400);
  assert.equal((empty.body as any).error.code, 'kb.chat.empty');
  const long = await handleChatApi({ method: 'POST', pathname: '/send' }, JSON.stringify({ sessionId: SID, text: 'x'.repeat(8001) }), deps());
  assert.equal(long.status, 413);
  const noSession = await handleChatApi({ method: 'POST', pathname: '/send' }, JSON.stringify({ text: 'x' }), deps());
  assert.equal(noSession.status, 400);
  assert.equal((noSession.body as any).error.code, 'kb.chat.session');
});

test('chat api: /events is read by GET and refuses a session id it cannot trust', async () => {
  const wrongMethod = await handleChatApi({ method: 'POST', pathname: '/events' }, '{}', deps());
  assert.equal(wrongMethod.status, 405);
  assert.equal((wrongMethod.body as any).error.code, 'kb.chat.method');
  const bad = await handleChatApi({ method: 'GET', pathname: '/events', query: '?sessionId=../x' }, '', deps());
  assert.equal(bad.status, 400);
  assert.equal((bad.body as any).error.code, 'kb.chat.session');
});

test('chat api: the column reads this session\'s own messages back', async () => {
  const events = [
    { seq: 1, type: 'user/message', data: { content: [{ type: 'text', text: '静态电流是多少' }] } },
    { seq: 2, type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '12 µA。' }] } } },
    { seq: 3, type: 'tool/call', data: { name: 'kb_query' } },
  ];
  const res = await handleChatApi(
    { method: 'GET', pathname: '/events', query: '?sessionId=' + encodeURIComponent(SID) },
    '',
    { ...deps(), eventsFor: () => events },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    ok: true,
    sessionId: SID,
    messages: [
      { seq: 1, role: 'user', text: '静态电流是多少' },
      { seq: 2, role: 'assistant', text: '12 µA。' },
    ],
  });
  assert.equal((res.body as any).messages.length, 2, 'a tool call is not a message the column can show');
});

test('chat api: a log it cannot reach is reported, not shown as an empty conversation', async () => {
  const missing = await handleChatApi({ method: 'GET', pathname: '/events', query: '?sessionId=' + encodeURIComponent(SID) }, '', deps());
  assert.equal(missing.status, 503);
  assert.equal((missing.body as any).error.code, 'kb.chat.unbound');
  const unreadable = await handleChatApi(
    { method: 'GET', pathname: '/events', query: '?sessionId=' + encodeURIComponent(SID) },
    '',
    { ...deps(), eventsFor: () => undefined },
  );
  assert.equal(unreadable.status, 503, 'an unreadable log must not pass for an empty one');
});

test('chat api: the projection keeps the tail and drops what is not a message', () => {
  const raw = Array.from({ length: 120 }, (_v, index) => ({ seq: index + 1, type: 'user/message', data: { content: 'm' + index } }));
  const messages = projectEvents(raw);
  assert.equal(messages.length, 80);
  assert.equal(messages[0]!.seq, 41, 'the oldest of the tail is the 41st message');
  assert.equal(messages[79]!.seq, 120);
  assert.deepEqual(projectEvents([]), []);
  assert.deepEqual(projectEvents([{ seq: 1, type: 'turn/start', data: {} }, { seq: 2, type: 'user/message', data: { content: '   ' } }]), []);
});

test('chat api: the host\'s own injections are not the reader\'s words', () => {
  // The host logs its session reminders, batching rules and clock as user/message with a different
  // source kind. They are context for the model; drawn as bubbles they look like the reader typed them.
  const events = [
    { seq: 1, type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '测试' }] } },
    { seq: 2, type: 'user/message', data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '<system-reminder>…' }] } },
    { seq: 3, type: 'user/message', data: { source: { kind: 'dsh-ops:batching-guidance' }, content: [{ type: 'text', text: '# Batch tool calls' }] } },
    { seq: 4, type: 'user/message', data: { content: [{ type: 'text', text: '没有 source 的旧消息' }] } },
  ];
  const messages = projectEvents(events);
  assert.deepEqual(messages.map((message) => message.seq), [1, 4], 'only what the transcript would draw as a bubble is shown');
  assert.equal(messages[0]!.text, '测试');
});

test('chat api: a turn keeps its thinking and tool calls apart from its prose', () => {
  const events = [{
    seq: 1,
    type: 'assistant/message',
    data: {
      message: {
        content: [
          { type: 'reasoning', text: '先看日志。' },
          { type: 'tool-call', name: 'ops_bash', arguments: { command: 'ls' } },
          { type: 'text', text: '看完了。' },
        ],
      },
    },
  }];
  const messages = projectEvents(events);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]!.text, '看完了。', 'the prose is still the message body');
  const parts = messages[0]!.parts ?? [];
  assert.deepEqual(parts.map((part) => part.kind), ['reasoning', 'tool', 'text'], 'the seam between thinking, tools and the answer survives');
  assert.equal(parts[1]!.name, 'ops_bash', 'a tool part carries the name the reader folds under');
  assert.match(parts[1]!.text, /"command":"ls"/, 'the arguments are what the fold opens to');
});

test('chat api: a turn of nothing but thinking is still a turn the column can fold', () => {
  const messages = projectEvents([{ seq: 7, type: 'assistant/message', data: { message: { content: [{ type: 'reasoning', text: '想一下。' }] } } }]);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]!.text, '');
  assert.deepEqual((messages[0]!.parts ?? []).map((part) => part.kind), ['reasoning']);
});
