/**
 * Routes behind the knowledge page's own chat column.
 *
 * The host hands a conversation view no session id and no composer of its own, so the page cannot
 * embed the host's conversation. It can share that conversation's history instead: GET /events
 * projects the live event log the host keeps for the session, and POST /send hands a question to
 * the same session through the stock agent inbox — the path the composer itself takes. The right
 * column and the conversation tab therefore read and write one history, not two.
 */

/** The knowledge page posts here; matches the panel's API prefix. */
export const CHAT_ROUTE_PREFIX = '/api/v1/aikb/chat';

/** Session ids the host hands out are opaque; a sanity check keeps junk out of the inbox. */
const SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{3,127}$/;

/** The composer sends one message at a time; the cap keeps a pasted file out of the composer. */
const MAX_TEXT = 8000;

/** The column shows a tail, not an archive: a long session must not become a long response. */
const MAX_EVENTS = 80;

/** One message is shown whole; a single tool-heavy turn is not allowed to crowd out the rest. */
const MAX_EVENT_TEXT = 4000;

/** How much of one reasoning block the column keeps. */
const MAX_PART_TEXT = 2000;

/** How much of one tool call's arguments the column keeps. */
const MAX_TOOL_TEXT = 500;

/**
 * One piece of an assistant message.
 *
 * A model turn is not one block of prose: it thinks, calls tools, then answers. The column folds the
 * first two away and shows the third, so the projection keeps that seam instead of flattening it.
 */
export interface ChatApiPart {
  kind: 'text' | 'reasoning' | 'tool';
  text: string;
  /** The tool name, on a tool part only. */
  name?: string;
}

/** One projected message: enough for the column, and nothing that needs the host's renderer. */
export interface ChatApiEvent {
  seq: number;
  role: 'user' | 'assistant';
  text: string;
  /** An assistant message's blocks in order; absent when there is nothing to fold. */
  parts?: ChatApiPart[];
}

export interface ChatApiPrompt {
  send: (text: string) => Promise<{ ok: boolean; error?: string }>;
}

/**
 * Why a lookup found nothing, in words the column can act on.
 *
 * One sentence for every miss hid two different faults: a build that cannot reach the host's
 * registries at all, and an id no live conversation answers to. The reader was sent looking in the
 * wrong place, so a miss now carries its own reason.
 */
export interface ChatApiMiss {
  readonly miss: string;
}

export interface ChatApiDeps {
  /** Resolves the host's prompt entry point for a session, or undefined when this host has none. */
  promptFor: (sessionId: string) => ChatApiPrompt | ChatApiMiss | undefined;
  /**
   * The session's live event log, unprojected. Optional: a host without the sessions service
   * leaves the column empty instead of failing the route.
   */
  eventsFor?: (sessionId: string) => readonly unknown[] | ChatApiMiss | undefined;
}

function isMiss(value: unknown): value is ChatApiMiss {
  return value !== null && typeof value === 'object' && typeof (value as { miss?: unknown }).miss === 'string';
}

export interface ChatApiRequest {
  method: string;
  pathname: string;
  /** The raw query string, leading question mark included, when the caller kept it. */
  query?: string;
}

export interface ChatApiResult {
  status: number;
  body: unknown;
}

function fail(status: number, code: string, message: string): ChatApiResult {
  return { status, body: { ok: false, error: { code, message } } };
}

function parseBody(body: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body === '' ? '{}' : body);
    return parsed !== null && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return undefined;
  }
}

/** One content block, trimmed and clipped; the empty and the unknown are dropped. */
function partOf(block: unknown): ChatApiPart | undefined {
  if (block === null || typeof block !== 'object') return undefined;
  const record = block as { type?: unknown; text?: unknown; name?: unknown; arguments?: unknown };
  if (record.type === 'tool-call') {
    const name = typeof record.name === 'string' && record.name !== '' ? record.name : 'tool';
    // The arguments are what a reader opens the row for; they are already a string or an object the
    // model built, so a failed stringify is a row with no body, never a thrown projection.
    let body = '';
    try {
      body = typeof record.arguments === 'string' ? record.arguments : JSON.stringify(record.arguments ?? '');
    } catch {
      body = '';
    }
    const clipped = body.length > MAX_TOOL_TEXT ? body.slice(0, MAX_TOOL_TEXT) + '…' : body;
    return { kind: 'tool', text: clipped, name };
  }
  if (typeof record.text !== 'string') return undefined;
  const text = record.text.trim();
  if (text === '') return undefined;
  const clipped = text.length > MAX_PART_TEXT ? text.slice(0, MAX_PART_TEXT) + '…' : text;
  if (record.type === 'text') return { kind: 'text', text: clipped };
  if (record.type === 'reasoning') return { kind: 'reasoning', text: clipped };
  return undefined;
}

/**
 * Whether the host folds this input message away instead of drawing a bubble for it.
 *
 * The transcript classifies an input message by source kind: only source.kind === 'user' is a human
 * bubble, every other kind becomes a context row. A message with no source at all predates source
 * tagging, so it is treated as human rather than dropped.
 */
function isInjected(data: unknown): boolean {
  const source = (data as { source?: unknown } | undefined)?.source;
  if (source === null || typeof source !== 'object') return false;
  const kind = (source as { kind?: unknown }).kind;
  return typeof kind === 'string' && kind !== 'user';
}

/** A message's text: a bare string, or the text blocks of a content array. */
function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    const record = block as { type?: unknown; text?: unknown };
    if (record.type === 'text' && typeof record.text === 'string') parts.push(record.text);
  }
  return parts.join('');
}

/**
 * Projects a session's event log to the messages the column shows.
 *
 * Only the two message events are used: a user/message IS its data object, an assistant/message
 * wraps the message under data.message. Deltas and lifecycle events are dropped. An assistant message
 * keeps its thinking and tool calls as parts, so the column can fold them the way the transcript does
 * instead of showing a wall of reasoning as prose.
 */
export function projectEvents(raw: readonly unknown[]): ChatApiEvent[] {
  const messages: ChatApiEvent[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const event = raw[index] as { type?: unknown; seq?: unknown; data?: unknown } | null;
    if (event === null || typeof event !== 'object') continue;
    const seq = typeof event.seq === 'number' ? event.seq : index;
    const data = event.data as { content?: unknown; message?: { content?: unknown } } | undefined;
    let role: ChatApiEvent['role'] | undefined;
    let text = '';
    let parts: ChatApiPart[] | undefined;
    if (event.type === 'user/message') {
      // The host writes its own injections — session reminders, batching rules, the clock — as
      // user/message with a different source kind. They are context for the model, not something the
      // reader said, so the column shows only the messages the house itself would draw.
      if (isInjected(data)) continue;
      role = 'user';
      text = textOf(data?.content ?? data);
    } else if (event.type === 'assistant/message') {
      role = 'assistant';
      const content = data?.message?.content;
      text = textOf(content);
      if (Array.isArray(content)) {
        const folded: ChatApiPart[] = [];
        for (const block of content) {
          const part = partOf(block);
          if (part !== undefined) folded.push(part);
        }
        if (folded.some((part) => part.kind !== 'text')) parts = folded;
      }
    }
    if (role === undefined) continue;
    const trimmed = text.trim();
    // An assistant message that is only thinking and tool calls has no prose, but it is still the
    // shape of the turn: keep it when its parts carry something to fold.
    if (trimmed === '' && (parts === undefined || parts.length === 0)) continue;
    const message: ChatApiEvent = {
      seq,
      role,
      text: trimmed.length > MAX_EVENT_TEXT ? trimmed.slice(0, MAX_EVENT_TEXT) + '…' : trimmed,
    };
    if (parts !== undefined) message.parts = parts;
    messages.push(message);
  }
  return messages.length > MAX_EVENTS ? messages.slice(messages.length - MAX_EVENTS) : messages;
}

/** GET /events: the session's own history, as the column renders it. */
function eventsRoute(req: ChatApiRequest, deps: ChatApiDeps): ChatApiResult {
  if (req.method !== 'GET') return fail(405, 'kb.chat.method', 'Use GET for ' + req.pathname + '.');
  const search = new URLSearchParams(req.query ?? '');
  const sessionId = search.get('sessionId') ?? '';
  if (!SESSION_ID.test(sessionId)) return fail(400, 'kb.chat.session', 'Pick a conversation first: the knowledge column needs a session id.');
  // `undefined` is not an empty history: it is a host half that cannot reach the log. Reporting it
  // as an empty column would look exactly like a conversation that has said nothing yet.
  const raw = deps.eventsFor?.(sessionId);
  if (raw === undefined) {
    return fail(503, 'kb.chat.unbound', 'The host half cannot read the conversation log: restart DSH after installing this build.');
  }
  if (isMiss(raw)) return fail(503, 'kb.chat.unbound', raw.miss);
  const messages = projectEvents(raw);
  return { status: 200, body: { ok: true, sessionId, messages } };
}

/**
 * Two routes: POST /send hands the question to the conversation and tells the page whether it was
 * taken; GET /events reads that conversation back. A refused message is reported with its reason so
 * the page can keep the words in the input instead of pretending they were delivered.
 */
export async function handleChatApi(req: ChatApiRequest, body: string, deps: ChatApiDeps): Promise<ChatApiResult> {
  if (req.pathname === '/events') return eventsRoute(req, deps);
  if (req.pathname !== '/send') return fail(404, 'kb.chat.unknown', 'Unknown chat route: ' + req.pathname + '.');
  if (req.method !== 'POST') return fail(405, 'kb.chat.method', 'Use POST for ' + req.pathname + '.');

  const record = parseBody(body);
  if (record === undefined) return fail(400, 'kb.chat.json', 'The request body is not JSON.');
  const sessionId = typeof record.sessionId === 'string' ? record.sessionId : '';
  const text = typeof record.text === 'string' ? record.text.trim() : '';
  if (!SESSION_ID.test(sessionId)) return fail(400, 'kb.chat.session', 'Pick a conversation first: the knowledge input needs a session id.');
  if (text === '') return fail(400, 'kb.chat.empty', 'Write a question before sending.');
  if (text.length > MAX_TEXT) return fail(413, 'kb.chat.too-long', 'Keep the question under ' + MAX_TEXT + ' characters.');

  const prompt = deps.promptFor(sessionId);
  if (prompt === undefined) return fail(503, 'kb.chat.unavailable', 'That conversation is not open in this window right now: switch to it once, then send again.');
  if (isMiss(prompt)) return fail(503, 'kb.chat.unavailable', prompt.miss);
  const result = await prompt.send(text);
  if (!result.ok) return fail(409, 'kb.chat.send', result.error ?? 'The conversation refused the message.');
  return { status: 200, body: { ok: true } };
}
