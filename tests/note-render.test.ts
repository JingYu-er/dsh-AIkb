import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';

const NL = String.fromCharCode(10);
const source = readFileSync(join(process.cwd(), 'scripts/note-render.js'), 'utf8');

function renderer(): any {
  const sandbox: any = { window: {} };
  runInNewContext(source, sandbox);
  return sandbox.window.KbNoteRender;
}

test('frontmatter, tables, tasks and callouts render as structured HTML', () => {
  const R = renderer();
  const md = [
    '---',
    'title: 排版自检',
    'tags: [markdown, "视觉 验收"]',
    '---',
    '# 一级标题',
    '',
    '| 能力 | 状态 |',
    '| :--- | ---: |',
    '| 公式 | 完成 |',
    '',
    '- [x] 已完成',
    '- [ ] 未完成',
    '',
    '> [!warning] 注意',
    '> callout',
  ].join(NL);
  const html = R.render(md);
  assert.ok(html.includes('class="props"'), 'frontmatter becomes a property card');
  assert.ok(html.includes('class="prop-chip">markdown'), 'inline tags become chips');
  assert.ok(html.includes('视觉 验收'), 'quoted tag values stay intact');
  assert.ok(html.includes('<h1>一级标题</h1>'), 'headings render');
  assert.ok(html.includes('style="text-align:right"'), 'table alignment renders');
  assert.ok(html.includes('type="checkbox" disabled checked'), 'checked tasks render');
  assert.ok(html.includes('class="callout warning"'), 'callouts render');
});

test('inline syntax, math fallback, wikilinks and local assets render', () => {
  const R = renderer();
  const md = '行内 $E=mc^2$ 与 [[目标|别名]]、![[pixel.svg]] 和 #标签' + NL + NL + '$$' + NL + 'x^2' + NL + '$$';
  const html = R.render(md, {
    assetUrl: (name: string) => '/api/asset?name=' + name,
    math: () => '',
  });
  assert.ok(html.includes('class="math-src"'), 'inline math falls back to TeX source');
  assert.ok(html.includes('class="mathblock"'), 'display math gets its own block');
  assert.ok(html.includes('data-wiki="目标"'), 'wikilinks keep their target');
  assert.ok(html.includes('alt="pixel.svg"'), 'embeds keep their label');
  assert.ok(html.includes('src="/api/asset?name=pixel.svg"'), 'embeds ask the server for the asset');
  assert.ok(html.includes('class="tag">#标签'), 'hashtags render as tags');
});

test('Obsidian image sizes and relative Markdown images use the asset route', () => {
  const R = renderer();
  const md = '![[pixel.svg|280]]' + NL + NL + '![[pixel.svg|280x120]]' + NL + NL + '![](../img/a.png)' + NL + NL + '![](https://example.test/b.png)';
  const html = R.render(md, {
    assetUrl: (name: string) => '/api/asset?name=' + name,
  });
  assert.ok(html.includes('style="width:280px"'), 'a numeric label becomes an image width');
  assert.ok(html.includes('style="width:280px;height:120px"'), 'WxH labels set both dimensions');
  assert.ok(!html.includes('embed-cap'), 'a size label is a dimension, not a caption');
  assert.ok(html.includes('src="/api/asset?name=../img/a.png"'), 'relative Markdown images go through the asset route');
  assert.ok(html.includes('src="https://example.test/b.png"'), 'absolute Markdown images are left alone');
});

test('a custom math renderer receives inline and display mode', () => {
  const R = renderer();
  const html = R.render('$x$', {
    math: (tex: string, display: boolean) => '<katex data-d="' + (display ? '1' : '0') + '">' + tex + '</katex>',
  });
  assert.ok(html.includes('<katex data-d="0">x</katex>'));
});

test('display math on a text line renders as display math', () => {
  const R = renderer();
  const md = '则$$I_{S}=\\frac{V_{S}}{Z_{CS}}\\tag{1}$$其中$V_{S}$是电压，且$$I_{S}^{\\prime}$$结束。';
  const html = R.render(md, {
    math: (tex: string, display: boolean) => '<katex data-d="' + (display ? '1' : '0') + '">' + tex + '</katex>',
  });
  assert.equal((html.match(/data-d="1"/g) || []).length, 2, 'both $$ blocks use display mode');
  assert.equal((html.match(/data-d="0"/g) || []).length, 1, 'the single-dollar formula stays inline');
  assert.ok(html.includes('其中'), 'text after a display formula is preserved');
  assert.ok(html.includes('结束'), 'text after the second display formula is preserved');
  assert.ok(html.includes('\\tag{1}'), 'the tag survives');
  assert.equal(html.includes('math-src'), false, 'display math is not left as raw source');
});

test('a line starting with display math can continue with text and another formula', () => {
  const R = renderer();
  const md = '$$V_{+}=I_{b+}(R_{2}||R_{ic+})-V_{os}\\tag{9}$$可得：$$V_{o}^{\\prime}=A_{o}V_{os}\\tag{10}$$';
  const html = R.render(md, {
    math: (tex: string, display: boolean) => '<katex data-d="' + (display ? '1' : '0') + '">' + tex + '</katex>',
  });
  assert.equal((html.match(/data-d="1"/g) || []).length, 2, 'both display formulas render separately');
  assert.ok(html.includes('可得：'), 'text between the formulas is preserved');
  assert.ok(html.includes('\\tag{9}') && html.includes('\\tag{10}'), 'both tags survive');
  assert.equal(html.includes('$$'), false, 'no raw $$ pair is left behind');
});

test('tables pass renderer options to their cells', () => {
  const R = renderer();
  const md = ['| a | b |', '| --- | --- |', '| [[目标]] | $x$ |'].join(NL);
  const html = R.render(md, {
    assetUrl: () => '',
    math: (tex: string) => '<k>' + tex + '</k>',
  });
  assert.ok(html.includes('data-wiki="目标"'), 'wikilinks inside tables keep their target');
  assert.ok(html.includes('<k>x</k>'), 'math inside tables uses the configured renderer');
});

test('tables keep escaped pipes inside wikilink aliases', () => {
  const R = renderer();
  const md = [
    '|    引脚     | 说明  | 范围                                                     | 单位  |',
    '| :-------: | --- | ------------------------------------------------------ | :-: |',
    '| $V_{in}$  | 输入  | -3~33                                                  |  V  |',
    '| $V_{out}$ | 输出  | [[HOLTEK-HT71xx.pdf#page=5&selection=84,0,84,4\\|电气特性]] |     |',
    '|   $GND$   | 地   |                                                        |     |',
  ].join(NL);
  const html = R.render(md);
  assert.ok(html.includes('<table>'), 'the pipe in the alias must not break the table');
  assert.equal((html.match(/<tr>/g) || []).length, 4, 'one header row and three body rows');
  assert.equal((html.match(/<td/g) || []).length, 12, 'four columns in every body row');
  assert.ok(
    html.includes('data-wiki="HOLTEK-HT71xx.pdf" data-heading="page=5&amp;selection=84,0,84,4"'),
    'the alias pipe is not part of the target or heading',
  );
  assert.ok(html.includes('title="电气特性"'), 'the alias is the label');
  assert.equal(html.includes(String.fromCharCode(92)), false, 'the backslash escape is consumed');
});

test('tables accept a single-hyphen centered delimiter', () => {
  const R = renderer();
  const md = ['| 名称 | 值 |', '| :---: | :-: |', '| a | 1 |'].join(NL);
  const html = R.render(md);
  assert.ok(html.includes('<table>'), ':-: is a valid delimiter cell');
  assert.equal((html.match(/<td/g) || []).length, 2, 'both columns keep their cells');
});

test('raw HTML and javascript URLs are neutralized', () => {
  const R = renderer();
  const md = '<script>alert(1)</script> [x](javascript:alert(1)) [[x" onmouseover="alert(1)]] <img src=x onerror=alert(1)>';
  const html = R.render(md);
  assert.equal(html.includes('<script>'), false);
  assert.equal(html.includes('javascript:'), false);
  assert.equal(html.includes('<img'), false);
  assert.equal(html.includes('onmouseover="'), false);
  assert.ok(html.includes('&lt;script&gt;'));
});

test('labels and URLs keep exactly one layer of escaping', () => {
  const R = renderer();
  const md = '[[R&D]] [A & B](https://example.test/?a=1&b=2) $a & b$';
  const html = R.render(md, { math: (tex: string) => '<k>' + tex + '</k>' });
  assert.ok(html.includes('data-wiki="R&amp;D"'));
  assert.ok(html.includes('>R&amp;D</a>'));
  assert.ok(html.includes('href="https://example.test/?a=1&amp;b=2"'));
  assert.ok(html.includes('>A &amp; B</a>'));
  assert.ok(html.includes('<k>a & b</k>'));
});

test('frontmatter inline lists and nested lists parse', () => {
  const R = renderer();
  const split = R.splitFrontmatter(['---', 'tags: [a, "b c"]', '---', 'body'].join(NL));
  assert.equal(JSON.stringify(split.data[0].value), JSON.stringify(['a', 'b c']));
  assert.equal(split.body, 'body');
  const html = R.render('- a' + NL + '  - b');
  assert.ok(html.includes('<li>a<ul><li>b</li></ul></li>'));
});