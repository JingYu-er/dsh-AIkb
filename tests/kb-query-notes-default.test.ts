import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as nodePath from 'node:path';
import test from 'node:test';
import { createKbQueryTool } from '../src/tools/kb-query.tool.js';

function makeVault(): string {
  const root = mkdtempSync(nodePath.join(tmpdir(), 'kb-notes-default-'));
  mkdirSync(nodePath.join(root, '.obsidian'), { recursive: true });
  mkdirSync(nodePath.join(root, '.wiki', 'index'), { recursive: true });
  writeFileSync(
    nodePath.join(root, '.wiki', 'index', 'catalog.json'),
    JSON.stringify({ version: 1, sources: {} }),
    'utf8',
  );
  writeFileSync(
    nodePath.join(root, 'zebra.md'),
    '# Zebra notes' + String.fromCharCode(10) + String.fromCharCode(10) +
      'The quokka calibration step is written down here so a lexical search can find it.' +
      String.fromCharCode(10),
    'utf8',
  );
  return root;
}

test('kb_query widens a query with an alias from the vault map', async () => {
  const root = makeVault();
  try {
    writeFileSync(
      nodePath.join(root, '.wiki', 'index', 'map.json'),
      JSON.stringify({
        schema: 'dsh-aikb/map@1',
        builtAt: '2026-01-01T00:00:00.000Z',
        docs: [],
        entities: [
          { id: 'rag', label: 'RAG', aliases: ['retrieval augmented generation'], mentions: [] },
        ],
      }),
      'utf8',
    );
    const tool = createKbQueryTool({ resolveRoot: () => root, notesLayerDefault: false });
    const report = await tool.execute({ query: 'RAG', topK: 5 }, {});
    assert.deepEqual(report.trace.expansions, [
      { term: 'retrieval augmented generation', source: 'entity' },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('kb_query searches notes by default and can opt out', async () => {
  const root = makeVault();
  try {
    const tool = createKbQueryTool({ resolveRoot: () => root, notesLayerDefault: true });
    const on = await tool.execute({ query: 'quokka calibration', topK: 5 }, {});
    assert.equal(on.notes?.hits, 1);
    assert.equal(on.hits[0]?.kind, 'note');
    assert.equal(on.library.notes, true);
    assert.equal(on.library.vectorStatus, 'missing');
    assert.equal(on.library.embeddedChunks, 0);
    const offTool = createKbQueryTool({ resolveRoot: () => root, notesLayerDefault: false });
    const off = await offTool.execute({ query: 'quokka calibration', topK: 5 }, {});
    assert.equal(off.notes?.hits ?? 0, 0);
    const explicit = await offTool.execute({ query: 'quokka calibration', topK: 5, notesLayer: true }, {});
    assert.equal(explicit.notes?.hits, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
