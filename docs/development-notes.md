# 开发笔记：故障、根因与防线

> 这份文件只记**修过的故障**：用户看到什么、真正的根因是什么、怎么修的、拿什么证明修好了、
> 以及下次怎么在提交前就挡住同类问题。
>
> 与 [NOTES.md](NOTES.md) 的分工：NOTES 记设计取舍、实测数字和被回退的方案；这里记「坑」。
> 两者都按时间倒序，新的在上。

约定：

- **一条只记一个根因。** 一个提交里有两个独立根因就写两条，不要合并成「若干问题」。
- **没有「防线」不算修完。** 防线必须是一个测试、一条代码不变量、一个报告字段或一条检查清单，
  不能只写「以后注意」。
- **同一个问题第二次出现时，先翻旧条目**，在旧条目下补一行「复发」，并说明上次的防线为什么没挡住。
- 可以保留死路：试过但放弃的方案写一句「试过 X，失败因为 Y」，避免下一个人再走。

---

## 速查：反复出现的七种模式

| 模式 | 典型症状 | 硬规则 |
| --- | --- | --- |
| 报告字段口径混淆 | 磁盘上明明有数据，报告却是 0 / missing | 库存、本次使用、能力必须分成不同字段；字段名要能单独回答其中一个问题 |
| 失败被归零 | 权限错误、进程失败被写成「没有数据」 | 每个 catch 先分类 missing / denied / partial，禁止直接把异常变成 0 继续 |
| 输入被静默忽略 | 请求返回 200，但什么都没保存 | 写接口必须确认「至少消费了一个字段」；旧 payload 形状要么兼容，要么 400 |
| 派生状态只写一次 | 标成 stale / failed 后再也回不来 | 派生状态必须能由原始证据重算，并测双向转换 |
| 缓存键漏输入 | 文件换了，查询还是旧内容 | key 必须列全影响输出的输入：path、size、mtime、版本、选项 |
| 默认值多处复制 | 改了配置默认值，工具/设置页还是旧行为 | 默认值只定义一次，其余引用；变更时按清单核对五处 |
| 跨边界形态被当成一种 | schema / undefined / Windows 路径 / URL 在边界处失真 | 每个边界一个投影函数；用宿主的真实输入做契约测试 |

---

## 2026-11-29 — 面板刷新后整页卡死

**现象.** 刷新 7341 面板后页面完全不响应，任何 CDP `Runtime.evaluate` 都在 30 秒后超时；服务端 `GET /` 仍是 200 / 58,071 B / 3.5 ms。

**根因.** `scripts/kb-ui-note.js` 用 `MutationObserver` 监听 `#tree` 的 `childList`，回调里调 `renderTree()`；而 `renderTree()` 每次无条件写 `byId.tree.innerHTML`。写入本身又触发 observer，形成无限微任务循环，主线程一直被渲染占满。

**修法.** `renderTree()` 先把结果算进局部 `html`，只有 `byId.tree.innerHTML !== html` 时才写 DOM；空树分支也加同样的相等判断。渲染仍是全量替换，只是内容没变时不再制造 mutation。

**验证.** `node --check scripts/kb-ui-note.js` 通过，`npm test` 415/415；修复前刷新后 `Runtime.evaluate timed out`，修复后 `location.reload()` 正常返回，`index.md` 自动重开并渲染 31 个 `.md-block`。

**防线.** 代码不变量：被 MutationObserver 观察的节点，其渲染函数在状态未变时必须不写 DOM。`tests/ui.test.ts` 断言 `renderTree` 保留 `if (byId.tree.innerHTML !== html)` 这层比较。

---

## 2026-11-29 — 表格里的 wikilink 让整篇预览空白

**现象.** 笔记里只要出现带 wikilink 的表格，右侧预览就只剩属性卡，正文整段不出现；浏览器控制台报 `ReferenceError: opts is not defined`。

**根因.** `scripts/note-render.js` 的 `renderTable(lines, start)` 没有接收 `opts`，但单元格渲染调用 `renderInline(cell, opts)`。纯文本表格不会碰到这个分支，一旦单元格里有 `[[目标]]` 或 `$公式$`，`opts` 就在函数作用域外被引用。

**修复.** 签名改为 `renderTable(lines, start, opts)`，调用处传 `renderTable(lines, i, opts)`。

**验证.** `tests/note-render.test.ts` 的「tables pass renderer options to their cells」用带 `assetUrl` 和自定义 `math` 的表格断言 wikilink 与公式都能渲染；定向 13 tests 全过。

**防线.** 表格测试显式传入非空 `opts`，只修表面输出、不修参数传递会立刻抛错。

---

## 2026-11-29 — 行内链接、公式和标签被二次转义

**现象.** `[[R&D]]` 在预览里显示成 `R&amp;D`；`[A & B](https://example.test/?a=1&b=2)` 的文本和 href 都被多编码一层；公式里的 `&` 交给 KaTeX 前已经变成 `&amp;`。

**根因.** `renderInline()` 先对整段 Markdown 调 `esc()`，再在已转义的字符串上切 token；`wikiLink`、`embed`、Markdown 链接/图片、裸 URL 和行内公式又各自调 `esc()`/`attr()`。第一层转义没有被还原，于是 `&` 被编码两次。

**修复.** 新增 `unesc()` 解码 `&lt; &gt; &quot; &#39; &amp;`，每个 token 的 target/label/heading/href/src/tex 先 `unesc` 再输出；属性值仍由 `attr()` 编码，文本仍由 `esc()` 编码，保持一层转义。

**验证.** `tests/note-render.test.ts` 新增「labels and URLs keep exactly one layer of escaping」，对 `R&D`、含 `&` 的 URL 和公式逐一断言；浏览器 7344 实测 `data-wiki="R&amp;D"`、文本 `R&D`、href 原样。

**防线.** 转义测试覆盖 wiki、Markdown 链接、图片、裸 URL 和公式五条路径；任何一条再引入一次 `esc` 都会多出 `&amp;amp;`。

---

## 2026-11-29 — 矛盾页签没有绑定点击

**现象.** 点顶部「矛盾」没有任何反应，页面停在笔记列表；其他四个页签正常。

**根因.** `scripts/kb-ui.html` 的页签绑定只写了 notes/search/drafts/links 四个。`showTab` 和 `loadQueues` 都已支持 review，但 `byId["t-review"].onclick` 漏了。

**修复.** 补上 `byId["t-review"].onclick=function(){showTab("review")};`。

**验证.** `tests/ui.test.ts` 新增断言：五个页签 id 都必须有 `.onclick`；`npm test` 406 pass。浏览器实测点击后 `#queue` 为 flex、`#t-review` class 含 `on`。

**防线.** 测试按页签清单逐个检查绑定，新增页签忘接线也会红。

---

## 2026-11-29 — 质量优先收尾：检索、维护与序列化的五个独立根因

### rerank 候选池只有 BM25，向量召回被省掉

**现象.** 打开 `rerank` 后，`trace.stages.vector.ran` 是 `false`，一个只有向量能找对的改写问题仍然排在后面；用户的原话是「私人知识库，质量优先于效率，1–2 秒换更好结果值得」。

**根因.** `src/tools/kb-query.tool.ts` 为避免多算一次 query embedding，把 rerank 路径固定成 BM25 候选池；`src/application/kb-query.ts` 的候选注释也明确把向量命中排除。省下约 1–2 秒，代价是重排阶段永远看不到语义命中。

**修复.** rerank 候选池改为 hybrid：先取 `(fused ?? hybridOrder ?? ranked).slice(0, pool)`，再加 `vectorHits.slice(0, max(8, floor(pool/2)))` 去重；`needsQueryVector` 在 rerank 且无多 phrasing 时准备 embedding，失败静默回退 BM25+rerank。多 phrasing 且不 rerank 时仍只跑融合，不额外算向量。

**验证.** `tests/kb-query.test.ts` 的 rerank 用例现在提供 `vectors`/`queryVector`，断言 `retrieval === 'hybrid'` 且 `trace.stages.vector.ran === true`。定向 45 tests 通过；全量 405 pass。**未重跑 26 题基准**，所以不宣称混合池的分数提升，只保证行为不再丢召回。

**防线.** 测试同时断言「向量阶段真的跑了」和「最终检索标记是 hybrid」；只改候选池、忘改标记或反之都会红。

### 引用页不降权、别名没有词边界

**现象.** 泛词 `retrieval augmented generation` 的前三条是 2312.10997 的 References 页、同页第二条和 2404.16130 的 Conclusion；查 `Self-RAG` 时 `trace.expansions` 全是 `RAG` 的长别名。

**根因.** 查询没有 References 语义权重，References 页对泛词天然高频；括号定义正则允许长名里出现小写普通词，把 `Abstract The use of retrieval-augmented generation (RAG)` 整句抓成别名；`mentionsForm` 的拉丁前置边界只排除 `[a-z0-9]`，`Self-RAG` 里的 `RAG` 因前面的连字符不算边界而命中。

**修复.** `src/application/kb-query.ts` 新增 `REFERENCE_HEADING`、`REFERENCE_WEIGHT = 0.35`、`CITATION_INTENT`、`isReferenceChunk` 与 `referenceWeightOf`；引用形状的查询（arXiv/DOI/ISBN/ISSN、URL、`10.xxxx/`、长引号标题）保持全权重。`src/application/vault-map.ts` 新增 `isDefinitionPhrase`：2–8 词、首词不是 Abstract/Introduction/References 等标题、内容词大写、连接词例外；`kb-query.ts` 的拉丁前置边界改为 `(?<![a-z0-9-])`。

**验证.** `tests/kb-query.test.ts` 断言泛词命中正文、`arXiv:2005.11401` 仍命中 References；`tests/vault-map.test.ts` 用两句带 `(RAG)` 的正文断言别名不以 abstract/introduction 开头；`tests/kb-query.test.ts` 断言 `Self-RAG 反思` 只扩展出 `Self-Reflective RAG`。

**防线.** 引用页测试必须同时有「泛词降权」和「引用查询不降权」；别名测试必须用真实会误抓的句子，而不是构造干净例子。

### ingest 不更新地图、作业队列只执行 judge

**现象.** 新书入库后 `map.json` 仍是旧的实体数；面板把 `embed`/`ingest` 作业领走后立刻标 `kb.job.unsupported`。

**根因.** `runBootstrap` 是唯一调用地图重建的入口，`runIngest` 不碰地图；`scripts/kb-ui.mjs` 的 `claimNextJob` 分支只写了 `if (job.kind === 'judge')`，其余全部失败。

**修复.** `src/tools/kb-map.tool.ts` 导出 `refreshMapIfPresent`，只在 `map.json` 已存在时增量重建；`kb_ingest` 在 fresh 书 embed 后刷新，失败只写 `map.error` 不影响入库。面板新增 `runEmbedJob` 与 `runIngestJob`：后者准备 PyMuPDF、接受 `paths/pathPrefix/limit/force`、成功后补向量并刷地图，不做 OCR；`/api/jobs/run` 支持 judge/embed/ingest。

**验证.** `tests/kb-map-tool.test.ts` 覆盖「无 map 返回 undefined」「build 后增量重建且时间来自传入时钟」；`kb_ingest` 的 `map` 字段进入 output schema；全量 405 pass。

**防线.** 任何「派生状态随源更新」的路径都必须复用同一个 `refreshMapIfPresent`，不要在新入口里重写一遍重建逻辑；队列新增 kind 时测试必须覆盖「被领走后真的执行」，而不只是 enqueue 成功。

### tags 数组、memory id、index 覆盖与小库建议

**现象.** `kb_compile` 把 `tags: [rag, retrieval]` 写成 `tags: "[rag, retrieval]"`；`kb_memory add` 返回没有 id；`kb_index write:true` 直接把手写 `index.md` 覆盖；两篇同主题短笔记在 `kb_suggest_links` 里 0 候选。

**根因.** frontmatter 的 KEY_LINE 分支只认 scalar；memory 报告没带 id；index 写前没有备份；suggest-links 的 rareCutoff 对小库过严（任何词都不稀有），且 cosine 对短笔记天然偏低。

**修复.** `src/domain/frontmatter.ts` 新增 `parseInlineList`（仅 `[ ... ]` 形状，支持引号与逗号），序列化回 YAML dash list；`kb-memory.tool.ts` 返回 `id: result.mergedInto ?? item.id`；`kb-index.tool.ts` 写前备份到 `.wiki/backups/<ISO>-index.md`；`kb-suggest-links.ts` 的 rareCutoff 改为 `max(2, floor(total*0.012))`，小库候选下限 0.12，新增 overlap 系数，`smallCorpusClose = total<12 && shared>=3 && overlap>=0.45`。

**验证.** `tests/compile.test.ts` 断言数组往返为 dash list；`tests/kb-memory-tool.test.ts` 断言 add 的 id 匹配 `/^m-[0-9a-f]{10}$/`；`tests/suggest-links.test.ts` 断言 RAG/GraphRAG 两篇短笔记在小库能出候选。备份路径已由实现直接写盘，尚未在 OpenRAG 上重跑。

**防线.** 每个修复都配一个「旧行为会失败」的断言；备份是写入前的副作用，测试至少覆盖文件名与内容之一。

### 状态行闪烁

**现象.** 面板打开时完整库只需 11 ms，但标题栏仍先闪一下「正在检查更新」。

**根因.** `done`/空闲直接隐藏，但 `checking` 立即显示；网络往返再快也至少一帧。

**修复.** `scripts/kb-ui.html:75` 的 `#maint` 固定宽度并 `visibility:hidden`；`maintWanted/maintShown/maintShowTimer` 延迟 350 ms 才显示，快速完成取消显示，错误显示「更新未完成 · 点击重试」并 8 秒自动隐藏。

**验证.** 代码级已改；浏览器验收待做（完整库打开应完全看不到状态行，缺向量时 350 ms 后才出现）。

**防线.** 状态行只能由 `wantMaint` 驱动；不要在新分支里直接写 `textContent` 或 `style.display`。

---

## 2026-11-29 — 打开面板不会补向量：用户得自己想起 kb_embed

**现象.** 入库时 `embedOnIngest` 会补新书向量，但已有书缺向量、或升级模型后区块数对不上时，`kb_query` 只会回退 BM25 并提示运行 `kb_embed`。用户打开 KB 面板看到的仍是「能搜但结果变差」，没有任何地方说向量在缺。

**根因.** UI 服务只暴露查询与笔记接口，没有把 `runEmbedPass` 的增量计划接到面板生命周期上；`kb_query` 也刻意不在查询路径里补向量（一次搜索不该触发模型下载/长任务）。

**修复.** `scripts/kb-ui.mjs` 新增 `GET/POST /api/maintenance`：面板打开时 POST 一次，服务用 `runEmbedPass` 在后台按 catalog 的 chunk 数检查每本书，缺的补、对的跳过；同一时间只跑一个库，另一个库排队。`src/tools/embed-runner.ts` 新增 `onPlan` 回调，让状态从「正在检查更新」切到「正在更新」。`scripts/kb-ui.html` 只在标题栏显示一行小字，`done`/`idle` 立即隐藏，`error` 显示 6 秒。写开关或向量开关关闭时直接跳过，不弹错。

**验证.** `node --test tests/ui.test.ts` 3 pass；`npm test` 400 pass；临时复制 OpenRAG 索引并删掉 `2005.11401` 的 `.vec`，POST `?address=<临时库>` 后状态 `checking → working → done`，`todo:1, done:1`，`.vec` 重新出现；对已完整的 OpenRAG 与 MyObsidian 是 `checking → done, todo:0`，11 ms。

**防线.** `tests/ui.test.ts` 增加 `/api/maintenance` 的 GET/POST 断言；`onPlan` 是「检查」与「真正写向量」的分界，后续任何后台维护都要先出计划再进入 working，避免把空跑显示成更新中。

---

## 2026-11-28 — 实体抽取只认零件号：AI 方法名进不了地图，引用页反而成了证据

**提交** 本轮实体抽取与查询扩展。

**现象.** 地图里查不到 `RAG`、`Self-RAG`、`GraphRAG`、`GPT-4`；`Retrieval-Augmented
Generation (RAG)` 的长名只留下 `Augmented Generation`；参考文献页的 `RAG. arXiv:` 被算成
一次正文提及；查询扩展一度把 `reflection tokens` 里的 `EN`、`ON`、`REF`、`ns` 当成别名。

**根因.** 抽取只扫零件号形状的 `IDENTIFIER_TOKEN` 和 harvested glossary，没有大写缩写/驼峰/
连字符技术名的入口；括号定义正则的全名部分用 `[A-Z][A-Za-z]+`，遇到 `Retrieval-Augmented`
的连字符就停住，从后面的单词重新匹配；引用页没有语义过滤；别名匹配用 `includes`，短别名会
命中别的单词内部。

**修法.** 增加 `TECH_TOKEN`（缩写、`Self-RAG`/`GraphRAG` 这类混合词）与 `TECH_STOP`；括号
定义两侧都允许连字符；按 section/前 8 行识别 References/Bibliography/参考文献并跳过整页；查询
侧新增 `QueryEntity`，地图 label/alias 进入 `QueryOptions.entities`，合并 glossary 扩展并去重，
总量上限 8，来源写入 `trace.expansions`；拉丁别名改用词边界匹配，CJK 才用子串。

**验证.** `tests/vault-map.test.ts` 覆盖四种名称、括号别名和 References 排除；`tests/kb-query.test.ts`
覆盖 `glossary`/`entity` 来源与 `reflection tokens` 不匹配短别名；工具级测试确认 map.json 的
别名进入 trace。MyObsidian 重建：181 docs / 2824 entities / 22,429,356 B；`npm test`：400 pass /
0 fail。语料事实（2026-11-29 更正）：此前「这些 AI 方法名只在笔记里，PDF 索引没有」的结论是**错的**。OpenRAG 临时库的 PDF 里确实有这些内容：`RAG` 387 mentions/3 docs、`Self-RAG` 5/2312.10997、`GraphRAG` 35/2404.16130、`GPT-4` 13/2307.03172+2404.16130。当时是在 MyObsidian 的单库样本上外推，没有查另一套已注册语料。

**防线.** 地图测试必须同时断言「目标名存在」「括号长名完整」「References 页没有 mention」；
查询扩展必须有短别名不匹配单词内部的回归用例；`trace.expansions` 让「为什么多了这些词」可查，
而不是只看到命中变化。

---

## 2026-11-28 — 文档计数与包内容脱节：链接在包里断，护栏在脚本外

**提交** 本轮 docs/packaging。

**现象.** README 还写 387 unit tests（实际 396）；Design 段链到 `docs/NOTES.md` 与
`docs/development-notes.md`，但 `package.json` 的 `files` 只收了三个 docs，npm 包里的这两个链接是断的；
没有任何脚本检查包体，`files` 漏打或多打都只能靠人看；`HANDOFF.md` 还停在 0.1.0 / `74b5310`。

**根因.** 计数靠手抄，README 链接与 `files` 白名单没有同一个来源；打包没有硬上限；
交接文档是一次性生成的，没有随当前 HEAD 更新。

**修法.** 新增 `docs/reading-guide.md`（只放计数）与 `scripts/pack-size.mjs`（压缩 ≤ 1.5 MB、
解包 ≤ 5 MB、文件 ≤ 600）；`package.json` 的 `files` 改为收整个 `docs/`，scripts 加 `test:pack` / `test:size`；
README 计数改 396，`kb_query` 口径补上笔记层默认检索与 `library.vectorUsed`；旧 HANDOFF 归档，当前状态重写。

**验证.** `npm run test:size`：402 files，约 504 KiB 压缩 / 2.17 MiB 解包，在 1.5 MB / 5 MB / 600 上限内；
`npm test`：396 pass / 0 fail；`npm pack --dry-run --json` 可解析。

**防线.** 每次改文档或打包跑 `npm run test:size`；`docs/reading-guide.md` 的数字必须与 `npm test` /
`npm run test:size` 输出对齐；新增 README 链接时先检查 `package.json` 的 `files` 是否覆盖目标。

---
## 2026-11-28 — 向量就绪报告：把「本次用上」当成「库里已有」

**提交** 9ac7d11（引入 library 报告）、3ed844e（修正口径）。

**现象.** kb_query 的 library 块报告
embeddedChunks: 0、vectorStatus: "missing"，维护提示让调用方「call kb_embed once」。
但 MyObsidian 的 .wiki/index/vectors 里有 181 本书、27,073 块、384 维的完整向量，
kb_doctor 也显示 missingVectors: 0。按旧报告会去重建这两万七千块向量。

**根因.** 两层，都是把「本次查询的执行路径」当成了「库的库存」：

1. embeddedChunks 的表达式绑定了 vectorStage：

    ~~~ts
    const vectorStage = vectors !== undefined && queryVector !== undefined && queryVector.length > 0;
    const embeddedChunks = vectorStage && vectors !== undefined ? ... : 0;
    ~~~

   vectorStage 含 queryVector，所以只要本次没生成查询向量（rerank 分支、多问句融合分支提前
   return、嵌入环境不可用），库存就报 0。

2. rerank 与 extraQueries 分支在 loadVectors 之前就 return 了，连「磁盘上有多少」都没读到。
3. maintenance 把 vectorStatus !== "ready" 直接等同于「没建」，没有区分
   「没有向量」和「有向量、这次没用」。

**修法.**

- embeddedChunks 只依赖 vectors 是否存在：
  vectors === undefined ? 0 : Math.min(vectors.ids.length, Math.floor(vectors.data.length / vectors.dims))。
- library 新增 vectorUsed: boolean，记录本次是否真的走了向量阶段；库存与使用彻底分开。
- 把 loadVectors 提前到 rerank / extraQueries 分支之前，提前 return 的路径也能报告真实库存。
- maintenance 改成三分支：embeddedChunks === 0 才建议 kb_embed；partial 建议补剩余；
  ready 但 vectorUsed === false 时只说明「本次 BM25」，不建议重建。
- docs/TOOLS.md 明确两个字段的含义，避免调用方继续按旧口径判断。

**验证.**

- npm run typecheck 通过；npm test 395 pass / 0 fail（新增「stored vectors are reported even when
  this query has no query vector」）；npm run build 通过。
- 用构建后的 dist 模拟「向量已加载、没有查询向量」查 MyObsidian：
  retrieval: "bm25"，library { sources: 181, chunks: 27073, embeddedChunks: 27073,
  vectorStatus: "ready", vectorUsed: false }，旧误报消失。
- 正常带 embedding 的查询仍是 hybrid（lexical 64 候选 / 17 ms，vector 64 / 26 ms）。

**防线.**

- 字段命名规则：库存用名词（embeddedChunks），本次用过去分词/Used（vectorUsed），
  不允许一个字段同时承担两种含义。
- 测试矩阵必须包含「有库存、没有本次路径」这一格；只测「有 queryVector」会漏掉整个 bug。
- 维护提示按状态表决定，不按「只要不是 ready 就重建」的单一条件。

**同类复发.** 当天上午 d497f85 的就绪检查也把「空 toolchainDir 用默认值」报成缺失，见下方
2026-11-28 就绪条目。同一个模式：报告值不是从解析后的真实状态算的。

---

## 2026-11-28 — 向量写入被拒：权限失败被当成「没建」

**提交** 5620257。

**现象.** kb_embed 在受限 ACL / 沙箱环境下写 .wiki/index/vectors 时报
PermissionError: [Errno 13] Permission denied，整轮向量任务失败；用 base 解释器
（绕过 venv）重试后，同一个目录又能写。

**根因.** 向量任务用 <toolchainDir>/venv 里的解释器；这个解释器在特定 ACL / 沙箱下继承不到
目标目录的写权限。代码没有把「写被拒」和「没有数据」分开，也没有第二个可写解释器可用，
于是失败只能以「没建出来」的形式暴露。

**修法.**

- src/adapters/pdf/python-env.ts 新增 venvFallbackInterpreter：读 pyvenv.cfg 的 home/executable
  找到 base 解释器，并定位 venv 的 site-packages。
- src/adapters/embeddings/embedding.ts 首次失败且 looksDenied(code, stderr, reports) 为真时，
  用 base 解释器重跑一次，PYTHONPATH = venv site-packages + 原有 PYTHONPATH。
- 只重试一次；重试仍失败就保留原始 stderr，不再掩盖。
- src/tools/embed-runner.ts 负责把 fallback 传给嵌入任务。

**验证.**

- tests/python-env.test.ts：venv 能给出 base 解释器；普通解释器没有 fallback。
- tests/embedding.test.ts：第一次 PermissionError、第二次成功，断言 command 与 PYTHONPATH。
- 测试库真机验证：6 本书、1,212 块全部成功（NIST 800-53 908 块 / 122 s），
  kb_doctor 显示 vectorFiles 6、missingVectors 0。

**防线.**

- 任何「写文件」步骤都必须区分 missing / denied / partial；denied 不能静默变成 0。
- 失败报告保留原始 stderr，重试次数固定为 1，避免「失败—重试—再失败」拖长任务。
- 测试必须模拟「第一次被拒、第二次成功」，只测成功路径无法证明 fallback 存在。

---

## 2026-11-28 — 设置开关：界面改了，服务端却什么都没存

**提交** 56d7732。

**现象.** 设置页勾选「允许写入」「向量检索」等开关后，刷新又回到旧值；旧版客户端直接发扁平
配置 body 时，POST /config 返回 200，但配置没有变化。

**根因.** 两个独立问题叠在一起：

1. 开关的 onChange 只改本地 draft，真正保存依赖另一个动作；用户以为勾选即保存。
2. 服务端只读 body.patch：

    ~~~ts
    const patch = pickPatch(isObject(body.patch) ? body.patch : {});
    ~~~

   扁平 body 被替换成空对象，saveConfig(空) 仍然成功返回 200。请求「成功」了，
   但一个字段都没消费。

**修法.**

- 开关 onChange 立即 setDraft(next) 并 save(next)，标签改为「勾选即保存」。
- 保存遇到 409 时先 GET 最新 revision，再重试一次，避免两个页面互相覆盖。
- 服务端同时接受 body.patch 与扁平 body，扁平 body 不再被替换成空 patch。
- 测试补「POST config accepts a flat settings body」。

**验证.**

- tests/settings-api.test.ts：扁平 body 能保存 allowWrites 与 ocrWorkers；原有 stale revision
  用例仍拒绝写入且文件不变。
- 面板改为 onChange 即保存，成功后 adopt 响应并显示 revision；本轮没有人工回归 GUI，
  刷新后保持属于修复目标，由保存路径与单元测试覆盖。

**防线.**

- 写接口不允许「忽略全部输入还返回 200」；至少要 400，或明确报告 ignored 字段。
- 前后端契约测试同时覆盖两种 payload 形状；只测新形状会漏掉旧客户端。
- UI 的每次状态变更都要有可见的保存结果，不能只改本地 draft。

---

## 2026-11-28 — 记忆引用：stale 成了单向门，还误伤无关条目

**提交** 611b861。

**现象.** 一条记忆的原文引用暂时找不到时会被标成 stale；之后原文恢复，它仍然是 stale。
更糟的是，写入一条新记忆时，其他条目可能被一起误判成 stale。

**根因.** 两个问题：

1. 合并前只预载了「来件引用」的路径：

    ~~~ts
    await sources.preload(evidence.map((entry) => entry.path));
    ~~~

   但 planConsolidation 会重查所有条目；其他条目的路径不在 resolver 里，于是「找不到原文」，
   valid = 0，被标成 stale。
2. 循环开头直接跳过 stale：

    ~~~ts
    if (item.status === "stale" || item.evidence.length === 0) continue;
    ~~~

   stale 变成终态，即使证据恢复也不再检查。

**修法.**

- 预载路径改为「来件引用 ∪ 所有已存条目的引用路径」。
- 不再跳过 stale 条目；每次合并都重新核对全部证据。
- 全部证据重新可解析时，把状态改回 verified，并记录一条 restore 动作；
  ConsolidationActionKind 增加 "restore"。

**验证.**

- tests/vault-memory.test.ts 新增「restores a stale item once its evidence resolves again」；
  原有「找不到证据标 stale」用例继续通过。
- 一次写入不再因为 resolver 未预载而把无关条目误判成 stale。

**防线.**

- 派生状态（stale / verified）必须能由原始证据重算，不能只写一次。
- 任何「跳过某状态」的分支都要问：这个状态还会不会变回去？如果会，就不能 continue。
- 测试必须双向：verified → stale，以及 stale → verified。

---

## 2026-11-28 — 笔记默认检索：缓存键漏了「内容变了但 mtime 没变」

**提交** de8f29f。

**现象.** 笔记层默认关闭，用户以为书库搜不到自己的笔记；开启后，如果笔记被 checkout、
rsync -t 或其他保留时间戳的方式替换，查询仍可能命中旧索引。

**根因.** 笔记索引缓存键只用了「文件数 + 最新 mtime + 模式」：

~~~ts
const key = files.length + ":" + newest + ":" + (fieldWeight ? "field" : "legacy");
~~~

替换一篇笔记时，文件数不变、最新 mtime 可能不变甚至更旧，key 就命中旧缓存。另一个问题是
notesLayer 默认值同时出现在 config DEFAULTS、settings API、工具描述等多处，改一处容易漏。

**修法.**

- 缓存键改为逐文件 path + size + mtime，再拼模式；任何一篇内容变化都会换 key。
- notesLayer 默认改为 true，notesLimit 默认 3；config、settings、工具 schema、文档、测试同步。
- kb_doctor 增加 latestNoteAt / latestNotePath，回答「笔记层看到的最新一篇是什么」。
- 笔记向量复用书向量的 base 解释器 fallback（与上一条同源）。

**验证.**

- tests/kb-query-notes-default.test.ts：默认开启能命中笔记；显式关闭为 0；显式开启又能命中。
- tests/config-store.test.ts 与 tests/kb-doctor.test.ts 补默认值与最新笔记字段。
- 真机 MyObsidian：181 个来源、27,073 块；查询「运算放大器 偏置电流」命中 3 条笔记 + 2 条书页。

**防线.**

- 缓存 key 必须列全影响输出的输入；「最新 mtime」不是内容指纹。
- 默认值只在一处定义，其余引用；改默认值时按五处清单核对：config DEFAULTS、settings API、
  工具 schema/描述、文档、测试。
- 新默认值必须有「默认 / 显式关闭 / 显式开启」三态测试。

**复发.** 8ef83f3（2026-11-15）已经修过书索引的同类问题：缓存只比 sha256/path/chunk id，
重 OCR 不改 id 就复用旧 postings。笔记层又换成「文件数 + 最新 mtime」这种代理键，说明当时
没把「缓存键必须是内容指纹」写成规则。见下方 2026-11-15 条目。

## 2026-11-28 — 就绪检查：空 toolchainDir 是默认值，不是缺失

**提交** d497f85。

**现象.** 设置页把 toolchainDir 的 placeholder 显示为默认的 ~/.dsh-aikb/toolchain，但同一页的
readiness 又报 toolchainDir 缺失；一个本来健康的安装在设置页看起来「还没配完」。

**根因.** readiness 直接检查原始字符串 config.toolchainDir === ""，没有看解析后的默认值。
空字符串在这里有两个含义：「用户没填，走默认」和「确实没有」；代码只取了后者。

**修法.** readiness 不再把 toolchainDir 当缺失，首跑门禁只要求 vaults / activeVault 与 packDir；
注释明确空值代表默认根。测试补断言 KB_CONFIG 指向临时目录，防止 env 泄漏时写到开发者真实配置。

**验证.** tests/config-store.test.ts、tests/settings-api.test.ts 通过；健康默认配置的 readiness 为空。

**防线.**

- 报告「缺什么」必须基于解析后的有效配置，不是原始字符串。
- 空值的语义要写清：是默认、是禁用，还是缺失；三者不能共用一个 ""。
- 测试启动时先断言配置文件路径在临时目录，避免「测试写真实配置」这种隐性副作用。

**复发.** 当天晚上 library 又把「本次未用」报成「库存为 0」，见顶部条目；同一个模式：
报告值不是从真实状态算出来的。

---

## 2026-11-20 — inbox 三种东西被当成一种：队列、草稿、已编译/已提升

**提交** 8560aa0、23bfb00、03a98f1（同一天三次修同一块）。

**现象.** 收件箱把 inbox/links、inbox/review 里的机器队列表列成草稿；编译后队列也出现在
「已编译」；再点编译像没反应；查看已编译草稿报 ENOENT（去找 inbox/inbox/_compiled/...）；
已提升的草稿仍留在列表里。

**根因.** 「这是什么」全靠「在 inbox 下且是 .md」推断：

1. listDrafts 遍历整个 inbox，没有排除插件自己的顶层目录 _compiled / links / review，
   机器队列因此被当成可编译草稿。
2. 编译列表是 vault-relative（inbox/_compiled/...），草稿读取器是 inbox-relative；
   两套路径方言直接拼接，就变成 inbox/inbox/_compiled/...。
3. 「是否还需要编译/提升」看目录成员关系，不看 compiledHash 和 promote 的结果，
   所以已编译、已提升的条目还留在待办列表里。

**修法.**

- kb-compile 导出 QUEUE_DIRS = ["links", "review"]，isDraft 拒绝顶层队列目录；
  inbox-fs 在顶层跳过 _compiled / links / review，但保留嵌套的 notes/links（那不是保留目录）。
- UI 的 /api/draft 先剥掉前导 inbox/；/api/drafts 隐藏 compiledHash 已与内容一致的草稿；
  编译后直接选中输出。
- 已提升的草稿从列表隐藏，不再要求用户自己判断「这份是不是已经提升过」。

**验证.** tests/compile.test.ts 新增回归：顶层队列不算草稿，嵌套 notes/links 仍算；
UI 侧三处改动分别见 8560aa0 / 23bfb00 / 03a98f1 的 diff，本轮回填没有重新做人工 UI 回归。

**防线.**

- 每类产物一个分类器（draft / queue / compiled / promoted），不要用「在哪个目录」代替类型。
- 跨 API 的路径先归一化方言：inbox-relative 与 vault-relative 只能有一个入口。
- 「还需不需要处理」用内容哈希或显式标记，不用列表成员关系。

---

## 2026-11-16 — Windows 路径：文件系统路径、ESM URL、比较字符串是三种东西

**提交** e8a36ff、21b00d7。

**现象.** 面板里点任何笔记都 404；UI server 启动时面板一直空白，日志里只有一行
ERR_UNSUPPORTED_ESM_URL_SCHEME。

**根因.** 两处都把「路径字符串」当成了一种东西：

1. notePath() 用 join(vault, relative) 得到反斜杠路径，却拿它和正斜杠的 vault 字符串做
   startsWith；所有 /api/note、/api/links 都被判成越界，直接 404。
2. 动态 import(script) 直接传 D:\... 文件系统路径；ESM loader 只接受 file:// URL，
   抛出的错误又被外层 catch 吞掉，服务没起来，面板只能一直空白。

**修法.**

- notePath() 两边都 resolve，前缀检查用 root + sep，不再比较原始字符串。
- 动态 import 改为 import(pathToFileURL(script).href)。
- 端口统一到 7331，旧 7317 的残留进程不再干扰；kill 脚本同步补 7331。

**验证.** 7331 上真实笔记读取 570 字符，/api/links 返回 ok；探针调用 apply 后服务绑定 7341，
/api/notes 返回 543 条。

**防线.**

- 路径在边界处转换：文件系统用 resolve/sep，ESM 用 pathToFileURL().href，HTTP 用 URL。
- 比较路径前先 resolve 两边；不要拿拼接结果和原始配置字符串比前缀。
- 启动失败不能只 log；必须有可见状态，否则「空白面板」会把根因藏起来。
- 测试覆盖盘符、反斜杠、空格和中文路径。

---

## 2026-11-15 — 索引缓存：内容变了，键没变

**提交** 8ef83f3；2026-11-28 在笔记层复发（de8f29f）。

**现象.** 重新 OCR 或更换解析器之后，chunk id 没变，kb_query 仍然命中旧 postings；
缓存文件看起来有效，查询结果却对应旧文本。

**根因.** 缓存只比较 sha256 / path / chunk ids / counts。sha256 是原文件的哈希，不是抽出来的
文本的哈希；重 OCR 改了 text 但 chunk id 不变，所有比较都相等，旧缓存就被当成有效。

**修法.**

- SearchCacheSource 增加 textHash = sha256(每个 chunk 的 id + text，按 build 顺序)。
- 精确恢复与 append 前缀两条缓存路径都比 textHash。
- FORMAT_VERSION 从 1 升到 2，让已有缓存重建一次，避免旧格式被误读。
- 重 OCR 实验只记录在 README，没有全量采用（300 dpi 修了错字，但没改善词覆盖）。

**验证.** tests/retrieval.test.ts 新增「同 id、不同 text 必须重建」用例；README 记录了
300 dpi 重 OCR 实验的结果（修错字但不改善词覆盖，未全量采用）。

**防线.**

- 缓存键必须来自「真正被缓存的那份内容」，不是上一层文件的哈希、数量或最新时间。
- 缓存格式变更必须升版本号，并允许旧缓存一次性失效。
- 测试必须构造「id 不变、内容变」这种最容易被代理键漏掉的形状。

**复发.** 2026-11-28 笔记层又用「文件数 + 最新 mtime」当键，见顶部 de8f29f 条目；
说明当时只修了书索引，没有把「缓存键 = 内容指纹」变成通用规则。

---

## 2026-11-14 — 宿主契约：把作者侧对象直接递给宿主

**提交** 464ce8c、fa3d364、250bee3（同一天三次翻车，缺的是同一层适配）。

**现象.** 插件初版在宿主里有三种坏法：

1. apply() 抛 tools service unavailable，整包不加载；
2. 工具注册被宿主的 schema 校验拒绝，模型拿到的 parameters 也不是一个 object schema；
3. 工具输出里有显式 undefined 的键，JSON 序列化会把它丢掉，宿主按「必须无损」拒收。

**根因.** 没有适配层，把内部结构直接交给宿主：

- 宿主在 apply 前不保证 tools 服务就绪；插件没有声明 inject: ["tools"]，也没有在 apply 里
  先检查 ctx.tools，异常直接把整个包带下去。
- 作者 schema 用 per-property required: true 和裸 property map；宿主只接受 raw JSON Schema
  子集，required 必须是父对象的数组，parameters 必须整体是 object schema，模型会原样读到它。
- 返回值里显式 undefined 的键在 JSON 里不存在，宿主对结果做 JSON round-trip 时
  不再 deep-equal，于是以「value is not lossless JSON」拒收。

**修法.**

- src/index.ts 声明 inject: ["tools"]，apply 入口检查 ctx.tools；启动过程写
  .kb/logs/boot.log，记录 apply 进入、注册成功或失败原因（best-effort，写日志失败不影响加载）。
- src/tools/definition.ts 增加 toRawSchema / toRawParameters / toRegisteredTool / registerTool：
  把 required: true 收成父级 required 数组，把 parameters 编译成 raw object schema，
  output.schema 同样编译；所有工具统一走 registerTool。
- 250bee3 在输出边界剥离 undefined 键，kb_query 的 section 真正变成可选；
  tests/lossless.test.ts 锁住无损语义。

**验证.** tests/schema.test.ts 覆盖 raw schema 投影（54 行），tests/lossless.test.ts 覆盖
undefined 与可选字段（20 行）；启动日志会记录四个工具名与失败原因（.kb/logs/boot.log）。

**防线.**

- 任何跨边界对象都要有投影函数（registerTool），不允许把内部 schema / 返回值直接递给宿主。
- 契约测试用宿主接受的 raw schema 子集，不要只做到「自己的类型自洽」。
- 可选字段不能进 required；undefined 键在边界剥离，不能靠 JSON.stringify 的默认行为。
- 插件声明 inject，不假设服务在 apply 时已就绪；启动失败要留下可读的 boot 日志。

---

## 追加模板

复制下面这段，放在「速查」之后、旧条目之前：

~~~md
## YYYY-MM-DD — 一句话说清故障

**提交** 短哈希（如果是多次提交，写清哪次引入、哪次修正）。

**现象.** 用户看到的具体字段 / 命令 / 数字，不要写「有问题」。

**根因.** 不是「代码写错了」，而是哪条不变量被破坏；指到函数、字段或分支。

**修法.** 改了什么，为什么这样改；放弃的方案也写一句。

**验证.** 命令 + 数字 + 真实库结果；至少一个「修复前会失败」的用例。

**防线.** 测试名 / 代码不变量 / 报告字段 / 检查清单；没有防线就还没修完。
~~~

## 提交前 60 秒检查

1. 这次改的是**报告字段**吗？库存、本次使用、能力是否分开了？没有该路径时值是什么？
2. 这次改的是**失败处理**吗？missing / denied / partial 是否分开？有没有把异常变成 0？
3. 这次改的是**写接口或设置页**吗？旧 payload 还能不能存？空输入会不会返回 200？
4. 这次改的是**派生状态**吗？能不能从原始证据重算？反向转换有没有测试？
5. 这次改的是**缓存**吗？key 是否覆盖 path / size / mtime / 版本 / 选项？
6. 这次改的是**默认值**吗？五处是否同步？三态测试有没有？
7. 是否在 docs/development-notes.md 追加了一条？旧条目需要补「复发」吗？
