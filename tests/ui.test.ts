/** The page must parse and its handlers must bind; the server must serve, save and link. */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext, Script } from 'node:vm';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const root = process.cwd();
const NL = String.fromCharCode(10);

test('the page script parses and every byId key it uses is registered', () => {
  const html = readFileSync(join(root, 'scripts/kb-ui.html'), 'utf8');
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'page must carry an inline script');
  const code = String((match as RegExpMatchArray)[1]);
  assert.doesNotThrow(() => new Script(code), 'the page script must be valid JS');
  const list = code.match(/\[((?:\s*"[^"]+"\s*,?)+)\]\.forEach/);
  assert.ok(list, 'the byId id list must exist');
  const registered = new Set([...String((list as RegExpMatchArray)[1]).matchAll(/"([^"]+)"/g)].map((m) => m[1]));
  const used = new Set([...code.matchAll(/byId\.([A-Za-z0-9_-]+)/g)].map((m) => m[1]));
  const missing = [...used].filter((id) => !registered.has(id));
  assert.deepEqual(missing, [], 'byId keys used without being registered: ' + missing.join(', '));
  assert.match(code, /setLinksOpen\(/, 'the link drawer needs a toggle');
  assert.match(code, /linksOpen\?"block":"none"/, 'the link drawer must follow its open state instead of always showing');
});

test('every header tab has a click handler', () => {
  const html = readFileSync(join(root, 'scripts/kb-ui.html'), 'utf8');
  for (const id of ['t-notes', 't-search', 't-drafts', 't-links', 't-review']) {
    assert.match(html, new RegExp(`byId\\["${id}"\\]\\.onclick`), `${id} must be clickable`);
  }
});

test('draft, link and review tabs replace the file tree with their own left rail', () => {
  const html = readFileSync(join(root, 'scripts/kb-ui.html'), 'utf8');
  assert.match(html, /id="sideSplit"/);
  assert.match(html, /var ownRail=which==="drafts"\|\|which==="links"\|\|which==="review"/);
  assert.match(html, /byId\.side\.style\.display=ownRail\?"none":"flex"/);
  assert.match(html, /byId\.sideSplit\.style\.display=ownRail\?"none":""/);
  assert.match(html, /#plinks #ptext\{flex:0 0 288px/);
  assert.match(html, /#plinks #pside\{width:auto;flex:1/);
  assert.match(html, /selectPNote\(current\)/);
});

test('the note workspace scripts load after the page script and parse', () => {
  const html = readFileSync(join(root, 'scripts/kb-ui.html'), 'utf8');
  const inline = html.indexOf('<script>');
  const renderer = html.indexOf('<script src="/note-render.js"></script>');
  const controller = html.indexOf('<script src="/kb-ui-note.js"></script>');
  assert.ok(inline >= 0, 'the page carries an inline script');
  assert.ok(renderer > inline, 'the renderer loads after the page script');
  assert.ok(controller > renderer, 'the note controller loads after the renderer');
  for (const id of ['preview', 'nbody', 'modeSeg', 'expandall', 'collapseall', 'wc', 'wc2', 'linkstoggle', 'linkcount']) {
    assert.ok(html.includes('id="' + id + '"'), 'missing workspace element ' + id);
  }
  const renderSource = readFileSync(join(root, 'scripts/note-render.js'), 'utf8');
  const controllerSource = readFileSync(join(root, 'scripts/kb-ui-note.js'), 'utf8');
  assert.doesNotThrow(() => new Script(renderSource), 'the renderer must be valid JS');
  assert.doesNotThrow(() => new Script(controllerSource), 'the note controller must be valid JS');
  assert.ok(renderSource.includes('KbNoteRender'), 'the renderer must expose its API');
  assert.ok(controllerSource.includes('/api/asset'), 'the controller must resolve local assets');
  assert.ok(controllerSource.includes('class="md-block"'), 'the note pane must render block sections');
  assert.ok(controllerSource.includes('kb.lastNote'), 'the workspace must remember the last opened note');
  assert.match(controllerSource, /if \(byId\.tree\.innerHTML !== html\)/, 'the observed tree renderer must no-op when its markup is unchanged');
  assert.match(html, /#bar\{display:none/, 'the note action bar must stay hidden');
  assert.match(html, /#links\{display:none/, 'the link drawer must start hidden');
  assert.ok(controllerSource.includes('AUTOSAVE_MS'), 'the note controller must autosave');
  assert.ok(controllerSource.includes('scheduleSave'), 'autosave must be scheduled from edits');
  assert.ok(controllerSource.includes('openAttachment'), 'attachments must open in the pane');
  assert.ok(controllerSource.includes('isAttachmentName'), 'the tree and wikilinks must recognise attachments');
  assert.ok(controllerSource.includes('asset-frame'), 'PDF attachments need an embedded viewer');
  assert.match(controllerSource, /var target = resolveAttachment\(name\) \|\| name;/, 'short Obsidian embeds must resolve before the asset request');
  assert.match(html, /\.asset-frame\{/, 'the attachment viewer needs styles');
});

test('the client panel loads and renders without a browser', async () => {
  const captured: { factory?: (require: (id: string) => unknown) => any } = {};
  const timers: (() => void)[] = [];
  const sandbox: Record<string, unknown> = {
    window: {
      __ModuleLoader__: { load: (definition: any) => { captured.factory = definition.factory; } },
      setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
      clearTimeout: () => {},
    },
    console,
  };
  runInNewContext(readFileSync(join(root, 'client/kb-panel.js'), 'utf8'), sandbox);
  assert.equal(typeof captured.factory, 'function', 'the client bundle must register a factory');

  // Hooks are kept per component, the way React keeps them: one flat array shared by every
  // component makes each new hook in one component shift the state of the next, which turns an
  // unrelated render into a stray value instead of a browser-only bug.
  const hookStates = new Map<any, unknown[]>();
  const effectSlots = new Map<any, { deps?: readonly unknown[] }[]>();
  let owner: any = null;
  let cursor = 0;
  let pendingEffects: (() => void | (() => void))[] = [];

  const slotsOf = (): unknown[] => {
    let slots = hookStates.get(owner);
    if (!slots) { slots = []; hookStates.set(owner, slots); }
    return slots;
  };
  const effectSlotsOf = (): { deps?: readonly unknown[] }[] => {
    let slots = effectSlots.get(owner);
    if (!slots) { slots = []; effectSlots.set(owner, slots); }
    return slots;
  };

  const escapeText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escapeAttr = (value: string): string => escapeText(value).replace(/"/g, '&quot;');

  const fakeReact: any = {
    createElement: (type: any, props?: any, ...children: any[]) => ({ type, props: props || {}, children }),
    createContext: (value: any) => ({ Provider: null, value }),
    useRef(initial: any) {
      const index = cursor++;
      const slots = slotsOf();
      if (!(index in slots)) slots[index] = { current: initial };
      return slots[index];
    },
    useState(initial: any) {
      const index = cursor++;
      const slots = slotsOf();
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      const set = (next: any) => {
        const value = typeof next === 'function' ? next(slots[index]) : next;
        if (!Object.is(value, slots[index])) slots[index] = value;
      };
      return [slots[index], set];
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const index = cursor++;
      const slots = effectSlotsOf();
      const previous = slots[index];
      const changed = previous === undefined || deps === undefined || previous.deps === undefined
        || deps.length !== previous.deps.length
        || deps.some((value, i) => !Object.is(value, previous.deps?.[i]));
      if (changed) {
        slots[index] = { deps };
        pendingEffects.push(effect);
      }
    },
  };

  const renderNode = (node: any): string => {
    if (node === null || node === undefined || node === false || node === true) return '';
    if (typeof node === 'string' || typeof node === 'number') return escapeText(String(node));
    if (Array.isArray(node)) return node.map(renderNode).join('');
    if (typeof node.type === 'function') {
      const previousOwner = owner;
      const previousCursor = cursor;
      owner = node.type;
      cursor = 0;
      const out = renderNode(node.type(node.props));
      owner = previousOwner;
      cursor = previousCursor;
      return out;
    }
    const attributes = Object.entries(node.props || {})
      .filter(([key, value]) => key !== 'children' && key !== 'style' && key !== 'key'
        && typeof value !== 'function'
        && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'))
      .map(([key, value]) => value === false ? '' : ' ' + key + '="' + escapeAttr(String(value)) + '"')
      .join('');
    return '<' + node.type + attributes + '>' + (node.children as any[]).map(renderNode).join('') + '</' + node.type + '>';
  };

  const renderWithHooks = async (component: any): Promise<string> => {
    let html = '';
    for (let round = 0; round < 6; round++) {
      cursor = 0;
      pendingEffects = [];
      html = renderNode(fakeReact.createElement(component, {}));
      const effects = pendingEffects.slice();
      if (effects.length === 0) break;
      for (const effect of effects) effect();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    return html;
  };

  const response = (body: any, status = 200) => Promise.resolve({ status, ok: status === 200, json: async () => body });
  sandbox.fetch = async (input: any) => {
    const url = String(input);
    if (url.endsWith('/config')) {
      return response({
        ok: true,
        revision: 'r1',
        configPath: 'D:/cfg.json',
        activeVault: 'v1',
        vaults: [{ id: 'v1', name: 'Test', dir: 'D:/test', exists: true, active: true }],
        config: {
          packDir: '', toolchainDir: '', promoteDir: '', allowWrites: true,
          ocrEnabled: false, embedEnabled: true, embedOnIngest: true,
          rerankEnabled: false, notesLayer: true, ocrWorkers: 4,
        },
        missing: [],
      });
    }
    if (url.includes('/schema')) return response({ ok: true, exists: false, template: '# 库约定', allowWrites: true });
    if (url.endsWith('/feedback')) return response({ ok: true, rows: [] });
    return response({ ok: false, error: { message: 'unexpected request' } }, 404);
  };

  const mod = captured.factory!((id: string) => {
    if (id === 'react') return fakeReact;
    throw new Error('unexpected require: ' + id);
  });
  assert.equal(mod.name, 'dsh-aikb');
  // No slot-owning service beyond 'slots': declaring 'conversation.content' here once let this
  // plugin take a host slot name, ui-conversation stopped activating, and the View strip lost
  // every view including this one. The sidebar service went with the host-pane chat: this page
  // docks its own column, so it never opens a pane.
  assert.deepEqual(Array.from(mod.inject), ['slots'], 'only services the plugin touches: every other read is rejected by the host');

  const registered: { meta: any; component: any }[] = [];
  const injected: string[] = [];
  const effects: string[] = [];
  const fakeServices: Record<string, unknown> = {
    slots: {
      inject: (name: string, callback: () => unknown) => { injected.push(name); return callback(); },
      register: (meta: any, component: any) => { registered.push({ meta, component }); return meta; },
    },
  };
  mod.apply({
    ...fakeServices,
    // The host answers `ctx.get` for declared services and null for everything else; it must
    // never be consulted through a bare property read, which throws for undeclared names.
    get: (name: string) => fakeServices[name] ?? null,
    effect: (callback: () => unknown, label: string) => { effects.push(label); return callback(); },
  });
  // The view owns exactly one host slot name — itself. Any other claim on a host slot makes the
  // host's own entry for it ambiguous, and every view in the top strip goes with it.
  assert.ok(!injected.includes('conversation.composer'), 'the knowledge view must not take the host composer');
  assert.deepEqual(injected.filter((name) => name !== 'conversation.view' && name !== 'settings.section'), [],
    'the plugin touches no host slot besides the two it owns');
  assert.deepEqual(registered.map((entry) => entry.meta.name), ['conversation.view', 'settings.section']);
  const view = registered.find((entry) => entry.meta.name === 'conversation.view')!;
  assert.equal(view.meta.id, 'dsh-aikb');
  assert.equal(view.meta.order, 40);
  assert.equal(view.meta.label(), '知识库');

  // A host that does not offer the sidebar-chat services must still get the knowledge view: the
  // chat halves are optional, the view is not. Reading an undeclared service must also be safe —
  // the host half throws on such a property read, which used to take apply() down with it.
  // A host ctx that rejects every property read except the verbs must still get the view: the
  // plugin may only reach chat services through ctx.get.
  const hostileRegistered: any[] = [];
  const hostile = new Proxy({} as any, {
    get: (_target, prop) => {
      if (prop === 'then') return undefined;
      if (prop === 'get') return () => null;
      if (prop === 'effect') return () => undefined;
      if (prop === 'slots') {
        return {
          inject: (name: string, callback: () => unknown) => callback(),
          register: (meta: any) => { hostileRegistered.push(meta); return meta; },
        };
      }
      throw new Error('service "' + String(prop) + '" is not injected. Declare it: inject: [...] on your plugin');
    },
  });
  mod.apply(hostile);
  assert.deepEqual(hostileRegistered.map((meta: any) => meta.name).sort(), ['conversation.view', 'settings.section'],
    'every undeclared service read throws on the host, so the view must be registered without touching one');

  // The chat halves run before the view and may fail in any way at all: a broken one must never
  // cost the knowledge view its place in the top strip.
  const bareRegistered: any[] = [];
  mod.apply({
    slots: {
      inject: (name: string, callback: () => unknown) => callback(),
      register: (meta: any, component: any) => { bareRegistered.push({ meta, component }); return meta; },
    },
    get: () => null,
    effect: () => { throw new Error('the chat half cannot claim its effect here'); },
  });
  assert.ok(
    bareRegistered.some((entry) => entry.meta.name === 'conversation.view'),
    'the view must be registered even when the chat halves throw',
  );

  const page = await renderWithHooks(view.component);
  assert.match(page, /<iframe/);
  assert.match(page, /http:\/\/127\.0\.0\.1:7341\//);
  assert.match(page, /title="dsh-AIkb"/);
  assert.match(page, /正在载入知识库/);
  assert.doesNotMatch(page, /在新页打开/, 'the host header must not be rendered');
  const panelSource = readFileSync(join(root, 'client/kb-panel.js'), 'utf8');
  assert.match(panelSource, /flex: '1 1 0', minHeight: 0, overflow: 'hidden'/, 'the view must fill the host slot without using its content as flex basis');
  assert.match(panelSource, /display: 'block'/, 'the iframe must not add an inline baseline gap');
  // The conversation is a column of this view, not a host pane: a pane is handed no session id,
  // so a pane could only ever show the wrong history or an empty frame.
  assert.match(panelSource, /function KbChatDock\(props\)/, 'the column is part of the page');
  assert.match(panelSource, /'data-dsh-aikb-dock': ''/, 'the column marks itself for layout and for tests');
  assert.match(panelSource, /function useSessionId\(shellRef\)/, 'the session is found from the tree the view was mounted into');
  assert.match(panelSource, /node\.closest\('\[data-conversation-session\]'\)/, 'the host stamps the session id on the conversation root');
  assert.match(panelSource, /var CHAT_POLL_MS = 1200;/, 'the column follows the session log on a tick instead of holding a stream');
  assert.match(panelSource, /function chatUrl\(sessionId\)/, 'the transcript comes from this plugin\'s own host route');
  assert.match(panelSource, /chatPost\('\/send'/, 'sending goes through the host route, which posts into the same session');
  assert.doesNotMatch(panelSource, /useChatDock|KbChatTab|registerChat/, 'the host-pane chat is gone: nothing opens a pane or claims a tab type');
  // The host's input bar is hidden by finding the seat through this page's own node, never taken:
  // hiding by style keeps every slot name with its owner, and it needs neither :has() support nor a
  // stylesheet that survives the host's CSP.
  assert.match(panelSource, /'data-dsh-aikb-shell': ''/, 'the shell marks where this page is mounted');
  assert.match(panelSource, /SEAT_HOST_SELECTOR = '\[data-conversation-content\]'/, 'the seat is found by walking up from this page, not by a document-wide selector');
  assert.match(panelSource, /seat\.style\.display = 'none'/, 'the host input bar is hidden under this page');
  assert.match(panelSource, /return function \(\) \{ seat\.style\.display = before; \};/, 'unmounting the page restores the host bar');
  assert.match(panelSource, /minHeight: shellHeight > 0 \? 0 : 260/, 'the page keeps a height floor only until the slot height is known');
  // A percentage height only means something under a fixed-height parent. The host's slot is
  // content-sized, so the view measures that slot instead: otherwise the column grows the document
  // and the page scrolls, which is exactly the bug this guard keeps out.
  assert.match(panelSource, /function useShellHeight\(shellRef\)/, 'the view is as tall as the host slot, measured rather than inherited');
  assert.match(panelSource, /host\.style\.overflow = 'hidden'/, 'the host slot must stop scrolling while this view owns it');
  assert.match(panelSource, /ResizeObserver/, 'the pinned height follows a resized window');
  assert.match(panelSource, /overscrollBehavior: 'contain'/, 'the wheel stays inside the column instead of dragging the page');
  // A send is acknowledged before the host commits the turn; without an immediate pull the column
  // looks stuck, and without the id in the failure a mismatched conversation looks like a closed one.
  assert.match(panelSource, /function useChatLog\(sessionId, version\)/, 'the log can be pulled on demand, not only on the tick');
  assert.match(panelSource, /bumpVersion\(function \(count\) \{ return count \+ 1; \}\)/, 'a cleared input pulls the log again at once');
  assert.match(panelSource, /（会话 ' \+ sessionId \+ '）/, 'a failed send names the conversation it tried to reach');
    // The input is the conversation's own draft, not a second box: the host's editor is hidden here,
    // so the input service is the only channel that keeps both views on one draft.
    assert.match(panelSource, /function useComposerMirror\(sessionId, draft, setDraft\)/, 'the page mirrors the host draft instead of owning a second one');
    assert.match(panelSource, /conversation\.input\.for\(scoped\)/, 'the draft is reached through the conversation input service');
    assert.match(panelSource, /input\.insertText\(text, \{ start: 0, end: snapshot\.draft\.length, draftRev: snapshot\.draftRev \}\)/, 'a write replaces the whole draft against the revision it read');
    assert.match(panelSource, /if \(event\.isComposing \|\| event\.keyCode === 229\) return;/, 'Enter confirms an IME candidate instead of sending');
    assert.match(panelSource, /'data-dsh-aikb-dock-input': ''/, 'the column carries its own field, since the host bar is hidden');
    assert.match(panelSource, /clientCtx = ctx;/, 'the page keeps the context that reaches the services');
    // A message the transcript never drew is a message that was not really sent: the host only
    // classifies a user bubble when the source kind is `user`, and folds every other kind into a
    // context row.
    const chatHostSource = readFileSync(join(root, 'src/index.ts'), 'utf8');
    assert.match(chatHostSource, /source: \{ kind: 'user' \}/, 'the host sends the message as a user message, so the transcript draws a bubble');
    // A message without a role is a session the store refuses to reopen: validation reads `data.role`
    // on the next start and rejects the whole log, so the payload has to be a complete message.
    assert.match(chatHostSource, /role: 'user', content: \[/, 'the message carries its role, or the next start cannot read the session');
    // Thinking and tool calls are the road, not the answer: each folds to one line and starts closed,
    // the way the transcript above the column does it.
    assert.match(panelSource, /function DockFold\(props\)/, 'a reasoning block and a tool call each fold into one line');
    assert.match(panelSource, /var openState = React\.useState\(false\);/, 'a fold starts closed, so the answer stays readable');
    assert.match(panelSource, /'data-dsh-aikb-fold': ''/, 'the fold marks itself for tests');
    assert.match(panelSource, /part\.kind === 'reasoning'/, 'thinking is folded instead of printed as prose');
    assert.match(panelSource, /part\.kind === 'tool'/, 'a tool call is folded under its own name');
    // The answer above the column is markdown, so the answer inside it reads the same way: headings,
    // lists and fenced code are drawn rather than printed, and no message text is ever turned into an
    // HTML string on the way in.
    assert.match(panelSource, /function dockMarkdown\(text\)/, 'the answer is rendered as markdown instead of source');
    assert.match(panelSource, /function dockInline\(text\)/, 'inline code, bold and links are drawn rather than printed');
    assert.match(panelSource, /React\.createElement\('pre'/, 'a fenced block stays verbatim in a pre block');
    assert.doesNotMatch(panelSource, /innerHTML/, 'a rendered answer is never spliced in as markup');
    // One closed row per step, the way the transcript folds its own: thinking and the calls made
    // because of it share a fold instead of stacking one row per call.
    assert.match(panelSource, /function dockBlocks\(parts\)/, 'reasoning and tool calls are grouped into one step');
    assert.match(panelSource, /function dockStepsLabel\(items\)/, 'a step row counts what is inside without opening it');
    assert.match(panelSource, /label: dockStepsLabel\(block\.items\)/, 'each run of thinking and calls renders as a single fold');
    // The column is as wide as what is beside it needs. Its edge is dragged rather than fixed, so the
    // width is state, the handle sits on the border, and the chosen width survives the view closing.
    assert.match(panelSource, /function useDockWidth\(\)/, 'the column width is state, not a constant');
    assert.match(panelSource, /var DOCK_WIDTH_KEY = 'dsh-aikb:dock-width';/, 'the chosen width is remembered under one key');
    assert.match(panelSource, /function clampDockWidth\(value\)/, 'the width stays inside its bounds');
    assert.match(panelSource, /startX - moveEvent\.clientX/, 'dragging left widens the column that hangs off the right');
    assert.match(panelSource, /'data-dsh-aikb-dock-grab': ''/, 'the resize edge marks itself for tests');
    assert.doesNotMatch(panelSource, /flex: '0 0 ' \+ DOCK_WIDTH/, 'the column no longer renders at a fixed width');
    // Smoothness is a data-path question, not a frame-rate one: the host's column writes a custom
    // property on one node while dragging, so nothing re-renders between pointer moves. This column does
    // the same, and the transcript is memoised so a render that does happen stays cheap.
    assert.match(panelSource, /var DOCK_WIDTH_VAR = '--dsh-aikb-dock-width';/, 'the live width is a custom property, not React style');
    assert.match(panelSource, /applyDockWidth\(asideRef\.current, latest\)/, 'a drag writes the node instead of re-rendering per move');
    assert.match(panelSource, /var rows = useMemo\(function \(\) \{/, 'the transcript is built once per change, not once per frame');
    // A fast pull used to stall the column: one layout per pointer sample queued work faster than the
    // transcript could lay itself out at the new width, so the column fell behind and then looked
    // frozen; and a release outside the window sent no mouseup at all, leaving the drag live forever.
    // Now the newest sample is painted once per frame and the pointer is captured for the drag.
    assert.match(panelSource, /typeof window\.requestAnimationFrame === 'function'/, 'drag writes are paced by the frame, not by the pointer');
    assert.match(panelSource, /if \(!frame\) frame = nextFrame\(flush\);/, 'overtaken samples are dropped instead of queued');
    assert.match(panelSource, /typeof handle\.setPointerCapture === 'function'/, 'the drag keeps the pointer even when it leaves the window');
    assert.match(panelSource, /'pointercancel'/, 'a cancelled pointer ends the drag the way a release does');
    assert.match(panelSource, /var DOCK_MAX_WIDTH = 960;/, 'a pull can go wide enough that the ceiling is not read as a stall');
  assert.doesNotMatch(panelSource, /data-composer-seat': ''/, 'the page must not claim the seat node itself');
  assert.match(panelSource, /function hideWhenOffscreen\(\)/, 'a view hidden behind another tab must not draw its content off stage');
  // The regression guard for "the View strip went blank": never declare a host slot name.
  assert.doesNotMatch(panelSource, /registerFactory\(/, 'a factory entry would steal conversation.content from ui-conversation and blank the View strip');
  assert.doesNotMatch(panelSource, /inject\('conversation\.content'/, 'conversation.content belongs to the host, not to this plugin');
  assert.doesNotMatch(panelSource, /renderFactorySlot\(/, 'nothing here nests a host factory');
  assert.ok(!/conversation\.composer\.bar/.test(panelSource), 'the host input bar belongs to the host: nothing here registers into it');
  assert.ok(!/conversation\.composer\.bar/.test(panelSource), 'the host input bar stays the host\'s: the page docks a conversation instead of blanking a bar');
  assert.ok(!/data-dsh-aikb-composer/.test(panelSource), 'the page must not carry a second text box inside the note view');
  assert.doesNotMatch(panelSource, /sidebarRight|sidebar\.right\.pane\.tab/, 'the page never touches the host sidebar: its column is its own and every slot name stays with its owner');
  assert.doesNotMatch(panelSource, /inject\('conversation\.composer'/, 'nothing may register into the composer chain');
  assert.doesNotMatch(panelSource, /select: \(owner\)/, 'no slot may select itself into the composer chain');
  // Two slot registrations and nothing else on the plugin fiber: there is no tab type or resource
  // provider left to unregister, which is why unloading cannot leave a dangling pane behind.
  assert.deepEqual(effects, [], 'the plugin owns nothing on the fiber beyond its two slot registrations');

  // The host half resolves its registries through the root context. Binding them only from the child
  // handed back by inject() is how both routes came to answer "not open" for an open conversation.
  const hostSource = readFileSync(join(root, 'src/index.ts'), 'utf8');
  assert.match(hostSource, /bindServices\(anyCtx\)/, 'the registries are bound from the root context, not only from a child that may not inject');
  assert.match(hostSource, /logBoot\(bootRoot, 'chat-miss'/, 'a lookup that finds nothing records the id it tried');

  const uiHtml = readFileSync(join(root, 'scripts/kb-ui.html'), 'utf8');
  assert.match(uiHtml, /#preview,#pside,#ptext,#dview,#qrows\{scrollbar-width:none/, 'content panes must not reserve a visible scrollbar');

  timers.shift()!();
  const retried = await renderWithHooks(view.component);
  assert.match(retried, /http:\/\/127\.0\.0\.1:7341\/\?r=1/);

  const settingsEntry = registered.find((entry) => entry.meta.name === 'settings.section')!;
  const settings = await renderWithHooks(settingsEntry.component);
  assert.match(settings, /知识库/);
  assert.match(settings, /允许写入/);
  assert.match(settings, /同时检索笔记/);
  assert.match(settings, /D:\/test/);
  assert.match(settings, /D:\/cfg\.json/);
});

const vault = mkdtempSync(join(tmpdir(), 'dsh-aikb-ui-'));
mkdirSync(join(vault, 'sub'), { recursive: true });
mkdirSync(join(vault, 'inbox', '_compiled'), { recursive: true });
writeFileSync(join(vault, 'a.md'), '# A' + NL + '[[c.pdf]] and [[missing.md]]' + NL);
writeFileSync(join(vault, 'c.md'), '# C' + NL);
writeFileSync(join(vault, 'c.pdf'), 'pdf');
writeFileSync(join(vault, 'sub', 'b.md'), '# B' + NL);
writeFileSync(join(vault, 'pixel.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>');
writeFileSync(join(vault, 'inbox', 'd1.md'), '# draft' + NL);
writeFileSync(join(vault, 'inbox', '_compiled', 'c1.md'), '# compiled' + NL);

let server: Server | undefined;
let base = '';

test('server routes: notes, note, links, save and drafts', async () => {
  // A developer's real ~/.dsh-aikb/config.json would otherwise win over the vault passed to the server.
  process.env.KB_CONFIG = join(mkdtempSync(join(tmpdir(), 'dsh-aikb-ui-cfg-')), 'config.json');
  delete process.env.KB_VAULT;

  const mod = (await import(pathToFileURL(join(root, 'scripts/kb-ui.mjs')).href)) as unknown as {
    startUiServer: (options: Record<string, unknown>) => Promise<Server>;
  };
  server = await mod.startUiServer({ port: 0, vault, promoteDir: 'notes' });
  base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const get = async (p: string): Promise<any> => (await fetch(base + p)).json();

  const notes: any = await get('/api/notes');
  assert.equal(notes.ok, true);
  for (const expected of ['a.md', 'c.md', 'sub/b.md']) assert.ok(notes.notes.includes(expected), 'missing note ' + expected);
  assert.ok(!notes.notes.includes('c.pdf'), 'attachments must not appear as notes');

  const note: any = await get('/api/note?path=a.md');
  assert.equal(note.ok, true);
  assert.match(note.text, /\[\[c\.pdf\]\]/);
  assert.equal(typeof note.mtime, 'number');

  const script = await fetch(base + '/note-render.js');
  assert.equal(script.status, 200);
  assert.match(script.headers.get('content-type') ?? '', /javascript/u);
  assert.ok((await script.text()).includes('KbNoteRender'));

  const asset = await fetch(base + '/api/asset?from=sub%2Fb.md&name=pixel.svg');
  assert.equal(asset.status, 200);
  assert.equal(asset.headers.get('content-type'), 'image/svg+xml');
  assert.match(await asset.text(), /svg/u);

  const traversal = await fetch(base + '/api/asset?from=a.md&name=' + encodeURIComponent('../outside.svg'));
  assert.equal(traversal.status, 404);

  const links: any = await get('/api/links?path=a.md');
  assert.equal(links.ok, true);
  const pdf = links.out.find((l: any) => l.raw === 'c.pdf');
  assert.deepEqual({ path: pdf.path, kind: pdf.kind }, { path: 'c.md', kind: 'note' });
  assert.deepEqual(links.broken, ['missing.md']);

  const stale: any = await (await fetch(base + '/api/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'a.md', text: 'x', mtime: 1 }),
  })).json();
  assert.equal(stale.code, 'conflict');
  assert.match(stale.text, /\[\[c\.pdf\]\]/, 'a conflict must return the current text');

  const saved: any = await (await fetch(base + '/api/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: 'a.md', text: 'rewritten', mtime: note.mtime }),
  })).json();
  assert.equal(saved.ok, true);
  assert.equal(readFileSync(join(vault, 'a.md'), 'utf8'), 'rewritten');
  assert.ok(existsSync(saved.backup), 'a save must keep a backup copy');

  const drafts: any = await get('/api/drafts');
  assert.equal(drafts.ok, true);
  assert.deepEqual(drafts.drafts, ['d1.md']);
  assert.deepEqual(drafts.compiled, ['inbox/_compiled/c1.md']);

  const maint = await get('/api/maintenance');
  assert.equal(maint.ok, true);
  assert.ok(['idle', 'checking', 'working', 'done', 'error'].includes(maint.phase), 'unexpected maintenance phase ' + maint.phase);
  const started: any = await (await fetch(base + '/api/maintenance', { method: 'POST' })).json();
  assert.equal(started.ok, true);
});

after(() => {
  if (server !== undefined) server.close();
  delete process.env.KB_CONFIG;
});
