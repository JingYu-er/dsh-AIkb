import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createKbLinkApplyTool } from '../src/tools/kb-link-apply.tool.js';
import { createKbLinkReviewTool } from '../src/tools/kb-link-review.tool.js';
import { createKbLintTool } from '../src/tools/kb-lint.tool.js';
import { createKbReviewTool } from '../src/tools/kb-review.tool.js';
import { createKbSuggestLinksTool } from '../src/tools/kb-suggest-links.tool.js';

type AnyTool = {
  execute(args: Record<string, unknown>, exec: Record<string, unknown>): Promise<any>;
  output: { render(args: Record<string, unknown>, value: any): readonly { readonly text: string }[] };
};

async function failureText(tool: AnyTool, args: Record<string, unknown>): Promise<{ report: any; text: string }> {
  const report = await tool.execute(args, {});
  const text = tool.output.render(args, report).map((block) => block.text).join('\n');
  return { report, text };
}

test('read-only tools render a thrown scan error instead of an empty report', async () => {
  const throwingRoot = (): never => {
    throw Object.assign(new Error('vault is not configured'), { code: 'test.no-root' });
  };
  const cases: Array<{ label: string; tool: AnyTool }> = [
    { label: 'lint', tool: createKbLintTool({ resolveRoot: throwingRoot }) },
    { label: 'suggest', tool: createKbSuggestLinksTool({ resolveRoot: throwingRoot }) },
  ];
  for (const item of cases) {
    const { report, text } = await failureText(item.tool, {});
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, 'test.no-root');
    assert.match(text, new RegExp(item.label + ' failed \\[test\\.no-root\\]: vault is not configured'));
    assert.match(text, /vault: \(unresolved\)/);
    assert.doesNotMatch(text, /no findings|no unlinked note pairs/);
  }
});

test('write-gated tools name the disabled switch instead of an empty preview', async () => {
  const root = (): string => 'D:/tmp/dsh-aikb-vault';
  const readOnly = (): boolean => false;
  const cases: Array<{ label: string; tool: AnyTool; args: Record<string, unknown>; call: string }> = [
    {
      label: 'link-review',
      tool: createKbLinkReviewTool({ resolveRoot: root, allowWrites: readOnly }),
      args: { write: true },
      call: 'kb_link_review without write:true',
    },
    {
      label: 'link-apply',
      tool: createKbLinkApplyTool({ resolveRoot: root, allowWrites: readOnly }),
      args: { confirm: true },
      call: 'kb_link_apply without confirm:true',
    },
    {
      label: 'review',
      tool: createKbReviewTool({ resolveRoot: root, allowWrites: readOnly }),
      args: { write: true },
      call: 'kb_review without write:true',
    },
  ];
  for (const item of cases) {
    const { report, text } = await failureText(item.tool, item.args);
    assert.equal(report.ok, false);
    assert.equal(report.error?.code, 'kb.writes-disabled');
    assert.match(text, new RegExp(item.label + ' failed \\[kb\\.writes-disabled\\]: writes are disabled for this vault'));
    assert.ok(text.includes('call ' + item.call + ' for a preview.'), text);
    assert.doesNotMatch(text, /dry run|preview only/);
  }
});
