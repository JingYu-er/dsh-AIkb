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

  const states: unknown[] = [];
  const effectSlots: { deps?: readonly unknown[] }[] = [];
  let cursor = 0;
  let pendingEffects: (() => void | (() => void))[] = [];

  const escapeText = (value: string): string => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const escapeAttr = (value: string): string => escapeText(value).replace(/"/g, '&quot;');

  const fakeReact: any = {
    createElement: (type: any, props?: any, ...children: any[]) => ({ type, props: props || {}, children }),
    useState(initial: any) {
      const index = cursor++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      const set = (next: any) => {
        const value = typeof next === 'function' ? next(states[index]) : next;
        if (!Object.is(value, states[index])) states[index] = value;
      };
      return [states[index], set];
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      const index = cursor++;
      const previous = effectSlots[index];
      const changed = previous === undefined || deps === undefined || previous.deps === undefined
        || deps.length !== previous.deps.length
        || deps.some((value, i) => !Object.is(value, previous.deps?.[i]));
      if (changed) {
        effectSlots[index] = { deps };
        pendingEffects.push(effect);
      }
    },
  };

  const renderNode = (node: any): string => {
    if (node === null || node === undefined || node === false || node === true) return '';
    if (typeof node === 'string' || typeof node === 'number') return escapeText(String(node));
    if (Array.isArray(node)) return node.map(renderNode).join('');
    if (typeof node.type === 'function') return renderNode(node.type(node.props));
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
  assert.deepEqual(Array.from(mod.inject), ['slots']);

  const registered: { meta: any; component: any }[] = [];
  mod.apply({
    slots: {
      inject: (_name: string, callback: () => unknown) => callback(),
      register: (meta: any, component: any) => { registered.push({ meta, component }); return meta; },
    },
  });
  assert.deepEqual(registered.map((entry) => entry.meta.name), ['main', 'sidebar.panellist', 'settings.section']);
  assert.equal(registered[0]!.meta.key, 'dsh-aikb');
  assert.equal(registered[1]!.meta.id, 'dsh-aikb');
  assert.equal(registered[1]!.meta.order, 12);
  assert.equal(registered[1]!.meta.label(), '知识库');

  const icon = await renderWithHooks(registered[1]!.component);
  assert.match(icon, /<svg/);

  const page = await renderWithHooks(registered[0]!.component);
  assert.match(page, /<iframe/);
  assert.match(page, /http:\/\/127\.0\.0\.1:7341\//);
  assert.match(page, /title="dsh-AIkb"/);
  assert.match(page, /正在载入知识库/);
  assert.doesNotMatch(page, /在新页打开/, 'the host header must not be rendered');

  timers.shift()!();
  const retried = await renderWithHooks(registered[0]!.component);
  assert.match(retried, /http:\/\/127\.0\.0\.1:7341\/\?r=1/);

  states.length = 0;
  effectSlots.length = 0;
  const settings = await renderWithHooks(registered[2]!.component);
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
