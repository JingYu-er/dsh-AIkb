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

## 2026-12-01 快速拖动右栏：边缘先跟不上，随后像冻住

**症状.** 慢拖正常；快拖时边缘落后于指针，积压一会儿后完全不动，看起来像拖拽被打断。

**根因.** 每个 `pointermove` 都直接 `applyDockWidth(...)`。写一次宽度的代价不是改一个数字，而是让整段 transcript 按新宽度重新排版；快速拖动时指针采样率远高于排版能力，写入逐次排队、越排越长，于是先「跟不上」，积压到一秒左右就像冻住。上一版把宽度移出 React 只解决了「每帧重渲染」，没有解决「每个采样都重排版」。

**修法.** `client/kb-panel.js` 的 `startDrag`：`onMove` 只更新 `latest`，再用 `if (!frame) frame = nextFrame(flush)` 预约一帧；`flush` 每帧最多写一次节点，被它超越的采样直接丢弃；`endDrag` 再补写一次，保证松手位置精确。`nextFrame`/`dropFrame` 优先 `requestAnimationFrame`，退回 `setTimeout(..., 16)`，测试用的假环境没有 rAF 也能跑。

**防线.** `tests/ui.test.ts` 断言源码含 `typeof window.requestAnimationFrame === 'function'` 与 `if (!frame) frame = nextFrame(flush);`。

**复发提示.** 高频指针事件的正确形状是「合并到帧」，不是「更快地写」。先问这一写要付多少排版代价，再决定多久写一次。

## 2026-12-01 在窗口外松手后，右栏拖拽死住

**症状.** 拖动到窗口外松开再回来，宽度停在最后位置，光标一直是 col-resize，点别处也不恢复，直到下一次拖拽。

**根因.** 拖拽依赖 document 上的 `mousemove`/`mouseup`。松手发生在窗口之外时，`mouseup` 不会送到页面，监听器残留、收尾从未执行，拖拽名义上一直在进行。

**修法.** `startDrag` 用 `handle.setPointerCapture(pointerId)` 把后续采样与释放收回到把手（包在 try/catch 里，失败只损失捕获）；`pointerup`、`pointercancel`、window `blur` 都走同一个 `endDrag`，`done` 守卫保证只收尾一次，收尾时释放捕获并复原 `userSelect`/`cursor`。同时把 `DOCK_MAX_WIDTH` 抬到 960、视口系数 0.7→0.8：原上限一次快拖就能撞到，撞顶也读作「卡住」。

**防线.** `tests/ui.test.ts` 断言 `typeof handle.setPointerCapture === 'function'`、`'pointercancel'`、`var DOCK_MAX_WIDTH = 960;` 都在源码里。

**复发提示.** 任何「按下—移动—松开」都要先问：如果松手时指针不在这元素上、甚至不在窗口里，谁来收尾？

## 2026-12-01 右栏拖拽不跟手：每个 mousemove 都是一次全量重渲染

**症状.** 宽度可拖之后，用户对比出「左边的特别丝滑，右边的不太丝滑」：边缘追不上指针，松手时还会跳一下。

**根因.** 宽度只活在 React state 里。`onMove` 每次 `mousemove` 都 `setWidth(...)`，于是每移动一像素就重渲染整个 dock，而 `rows = messages.map(...)` 在渲染体内、没有记忆化——**每帧把全部答案重新解析一遍 markdown**。指针事件比帧密，渲染队列随之堆积，边缘只能落后。宿主左栏不是这样做的：宽度写在一个 CSS 变量上（`.mP3x-q_handle` + `[data-dragging]` 时 `transition:none`），拖拽期间只改那一个值，不经过 React。

**修法.** `client/kb-panel.js`：宽度改用自定义属性 `--dsh-aikb-dock-width`（`applyDockWidth(node, value)` / `dockWidthCss(fallback)`），aside 的 `flex` 与 `width` 都读 `var(--dsh-aikb-dock-width, 360px)`；拖拽时 `onMove` 直接 `applyDockWidth(asideRef.current, latest)`，**不再 setState**；只有 mouseup 落一次 `setWidth` + `writeDockWidth`，把「用户停在哪」写成下一次渲染的起点与持久值；`React.useEffect([width])` 负责挂载、resize 夹取与拖拽结束时把属性写回节点。同时把 `rows` 用 `useMemo`（`[messages]`）记忆化——测试里的假 React 没有 `useMemo`，所以加了一个 `typeof React.useMemo === 'function' ? ... : factory()` 的兜底，渲染路径不会因此崩掉。

**防线.** `tests/ui.test.ts` 断言源码含 `var DOCK_WIDTH_VAR = '--dsh-aikb-dock-width';`、`applyDockWidth(asideRef.current, latest)`、`var rows = useMemo(function () {`——分别锁住「宽度不走 React」「拖拽写的是节点」「列表不在每帧重建」；`doesNotMatch(/flex: '0 0 ' \+ DOCK_WIDTH/)` 仍然有效。

**复发提示.** 拖拽卡顿几乎总是数据路径问题，不是「 throttling 不够」：先问**一次指针移动会触发多少次渲染、每次渲染做什么**。有 DOM 节点可写就别把高频值放进 state；React 只管低频的提交（开始、结束、持久化）。

## 2026-12-01 右栏宽 360 写死：能渲染，但窄到读不了

**症状.** markdown 与统一折叠生效后，用户贴来一张只有 65px 宽、889px 高的截图：一行只剩几个汉字，列表被压成竖条。随后提出要求「右侧边栏聊天框这里，能不能也像改成像左侧栏一样，可拖拽调整宽度」。

**根因.** 宽度是常量而不是状态：`var DOCK_WIDTH = 360;` 同时写进 `flex: '0 0 360px'` 与 `width: 360`。`flex: 0 0` 不会缩，所以它既不能跟着窗口让，也没有任何给用户调的口子——阅读体验完全由这一个数字决定，而内容（表格、代码、长句）需要的宽度说的是另一回事。

**修法.** `client/kb-panel.js` 加 `DOCK_MIN_WIDTH = 280` / `DOCK_MAX_WIDTH = 720` / `DOCK_WIDTH_KEY = 'dsh-aikb:dock-width'`；`clampDockWidth(value)` 把值夹在 `[280, min(720, 视口×0.7)]`（上界在**夹取时**读 `window.innerWidth`，不是加载时——宽屏存的宽度不能把窄屏撑破）；`useDockWidth()` 用 `React.useState(readDockWidth)` 持有宽度并在 `resize` 时重新夹取；`grab`（mousedown + document 上的 mousemove/mouseup）把 `startX - moveEvent.clientX` 加到起始宽度上——列挂在右侧，所以往左拖才是变宽；拖拽期间锁 `document.body.style.userSelect`，宽度只在 mouseup 写一次 localStorage（每次 mousemove 写是每像素一次同步存储）；双击把手复位 360。把手是 aside 左边缘 6px 的绝对定位条（`data-dsh-aikb-dock-grab`），拖拽时染成 `TOK.accent`。

**防线.** `tests/ui.test.ts` 断言源码含 `function useDockWidth()`、`var DOCK_WIDTH_KEY = 'dsh-aikb:dock-width';`、`function clampDockWidth(value)`、`startX - moveEvent.clientX`、`'data-dsh-aikb-dock-grab': ''`，并用 `doesNotMatch(/flex: '0 0 ' \+ DOCK_WIDTH/)` 锁住「宽度不再是常量」。

**复发提示.** 面板宽度一旦是常量，就等于把「多宽合适」这个决定永久钉在写代码那一刻。要固定就写死并加 `flexShrink: 0` 保证它不被压；要让用户决定就做成状态 + 夹取 + 持久化，三者缺一都会退化成「能拖一次，刷新就回去」。

## 2026-12-01 右栏把答案当源码印出来：有文本，没有渲染器

**症状.** 知识库右栏的回复里出现 `**加粗**`、`### 标题`、三反引号围栏的原文；同一段内容在左侧对话页是渲染好的标题、列表与代码块。用户的原话是「输出的markdown格式的文本不是预览模式的，能不能改成像对话中这样的预览」。

**根因.** 渲染路径把 part 的正文直接当纯文本画：`React.createElement('div', null, part.text)` 加父级 `whiteSpace: 'pre-wrap'`。pre-wrap 会让换行与缩进都对，于是「排版没生效」看起来像「字体不对」，实际是根本没有 markdown 这一层。

**修法.** `client/kb-panel.js` 加 `dockMarkdown(text)` + `dockInline(text)`：块级覆盖围栏代码 / `#`…`######` 标题 / `---` / 有序与无序列表 / `>` 引用 / 段落（段内换行保留 `<br>`）；行内覆盖 strong、code、链接、em。全部用 `React.createElement` 建节点，**不拼 HTML 字符串、不碰 innerHTML**——正文是模型输出，拼串就是给自己开一个注入面。没有引入依赖，约 100 行。

**防线.** `tests/ui.test.ts` 断言源码含 `function dockMarkdown(text)`、`function dockInline(text)`、`React.createElement('pre'`，并用 `doesNotMatch(/innerHTML/)` 锁住「渲染不等于拼串」。

**复发提示.** 同一份数据在宿主对话页与自绘列各画一次时，先问「哪一边有渲染器」而不是「样式哪边不同」。pre-wrap 是最容易冒充「已渲染」的写法：它把换行做对了，于是缺的那一层看不出来。

## 2026-12-01 每一步工具调用各占一个折叠行：缺一个分组层

**症状.** 一次带多个工具的回答里，思考与工具调用各自成为一条「思考 · …」「工具调用 · …」折叠条，一屏十几条横条；左侧对话页把同样内容收成一行「已完成，用时 X 秒 · 已调用工具并运行了代码」。用户的原话是「思考过程能不能也像图三对话中这样，再加一个统一的折叠」。

**根因.** `rows` 按**单个 part** 渲染：`parts.map(...)` 里每个 `kind === 'reasoning'` / `'tool'` 都建一个 `DockFold`。part 之间没有聚合层，所以折叠粒度只能是「一次调用」，凑不出「一步」。

**修法.** 新增 `dockBlocks(parts)`：把连续的 reasoning / tool 合成一个 `{ kind: 'steps', items }` 块，文本 part 成为 `{ kind: 'text' }`（文本是天然的分界）。`dockStepsLabel(items)` 生成 `'思考过程 · N 段'` 或 `'思考与工具调用 · N 步'`；一个 steps 块渲染**一个** `DockFold`，展开后每项带「思考 · <headline>」/「工具调用 · <name>」子标题。`DockFold` 增加 `items`，仍默认收起、仍保留 `data-dsh-aikb-fold`。用户自己的消息不走这条路径（仍是纯文本）。

**防线.** `tests/ui.test.ts` 断言 `function dockBlocks(parts)`、`function dockStepsLabel(items)`、`label: dockStepsLabel(block.items)`；原有的 `part.kind === 'reasoning'` / `'tool'` 断言继续成立，保证分组没有把两种 part 搞混。

**复发提示.** 折叠粒度是产品决定，不是数据形状决定的：宿主按「一步」聚合（思考＋它引发的调用），按 part 渲染就只能得到「一次调用」一条。照抄宿主外观前，先数一下它一屏显示几条。

## 2026-12-01 发一条消息，整个会话打不开了：message 少了 role

**症状** 在知识库右栏发一句「测试」，回到对话页点「停止生成」，重启 DSH 后主对话历史加载失败：
`stored session "session-…" is corrupt: … failed validation: Error: session event at seq 76914 message must have role "user"（gateway/internal）`。

**根因** 宿主把每一轮的用户消息作为 `user/message` 事件写进会话日志，校验器对这类事件读的是 **`event.data.role` 本身**：

```js
const MESSAGE_ROLE_BY_TYPE = { "user/message": "user", "assistant/message": "assistant", … };
const message = type === "user/message" ? record : record?.["message"];
if (message["role"] !== expectedRole) throw new Error(`${subject} message must have role "${expectedRole}"`);
```

我们发的是 `{ content, source: { kind: 'user' } }` —— 少了 `role: 'user'`。实时回合里宿主会补全它，所以当场看不出问题；但「停止生成」会重写这条事件的 surface 记录，重写用的是原始 data，于是缺 role 的版本落盘。下次启动整份日志逐条校验，一条不合规就拒绝整个会话（不是丢一条消息，是历史全打不开）。

**修法** `src/index.ts`：`ChatMessage` 类型补 `role: 'user'`；`promptFor` 的 send 改成 `{ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } }`。

**防线** `tests/ui.test.ts` 断言宿主半的发送载荷匹配 `role: 'user', content: \[`。另外扫过 `~/.dsh/sessions` 下全部 101 个会话日志：只有这一个出现过缺 role 的 `user/message`。

**复发提示** 走宿主 API 发消息时，事件日志里的字段就是契约：只写自己渲染需要的字段，日志就会在下次启动时判自己不合法。核对基准是宿主自己的 `createUserMessage` 产物（`role` + `content` + `source.kind` + `id`），而不是「发出去看起来正常」。

## 2026-12-01 右栏把宿主的系统注入画成了用户气泡

**症状.** 右栏对话列里出现一整屏 `<system-reminder>…` 的长文，样式与用户自己发的消息一样（截图见 2026-12-01 的对话记录）。同一时刻真实用户消息「测试」反而被这些长文挤到很远。

**根因.** 宿主把自己的注入也写成 `user/message`：会话提醒用 `source.kind = 'runtime-context'`、批处理规则用 `'dsh-ops:batching-guidance'`、时钟用 `'time-context'`。转录按 `source.kind` 决定画不画气泡（`temp/asar/chat.js:11964`：只有 `"user"` 是人类气泡，其余折叠成 context 行），而 `projectEvents` 对 `user/message` 照单全收 —— 我们比宿主宽松，于是把上下文当成了人话。

**修法.** `src/application/chat-api.ts` 的 `projectEvents` 加 `isInjected(data)`：`source.kind` 存在且不等于 `'user'` 就 `continue`。**没有 `source` 的消息保留**——那是宿主开始打标签之前的旧消息，现有 tail 测试也依赖它被当作人类消息。

**防线.** `tests/chat-api.test.ts` 的「the host's own injections are not the reader's words」：四条消息分别是 `user` / `runtime-context` / `dsh-ops:batching-guidance` / 无 source，断言投影后只剩第 1、4 条。

**复发提示.** 凡是「某种消息不该出现」的问题，先看宿主**分类字段**（这里是 `source.kind`）而不是消息类型：同一 `type` 下不同 `source` 的语义可能完全相反。过滤时给「字段缺失」一个明确的默认值，否则老日志会被一起过滤掉。

## 2026-12-01 右栏发出去的消息在对话里看不见：source kind 不是 user

**症状.** 从右栏知识库对话列发送「测试」，接口 200、会话日志里也有这条 user 消息，但回到对话页只看到「已停止」「已调用工具并运行了代码」，看不到「测试」气泡。用户的原话是「虽然发出去了，但是我看不到我发的测试二字」。

**根因.** 宿主按 `source.kind` 给输入消息分类（`temp/asar/chat.js` 的 input-message 分支）：`kind === 'user'` 才生成 `{ kind: 'user', messageId, seq, time, content }` 的转录条目，其余 kind 一律折叠成 **context 行**（`contextMessage(...)`，并在 `:11999` 用 `state.kind === 'user' || 'steering'` 判断是否当人类气泡）。插件发的是 `{ kind: 'dsh-aikb-chat', form: 'message' }`，于是消息进了日志、回合也跑了，转录里却什么都不画——看起来像没发出去。`form` 只对 context 行有意义（`KNOWN_FORMS`: instructions/catalog/snapshot/notice/relay/recall），`kind: 'user'` 时不需要。

**修法.** `src/index.ts` 的 `promptFor` 改成 `source: { kind: 'user' }`（与 `dsh-better-sidebar` lib/index.js:7475 的 `createUserMessage({ content, source: { kind: 'user' } })` 一致），`ChatMessage` 的 `form` 变成可选。

**防线.** `tests/ui.test.ts` 读 `src/index.ts` 断言 `source: { kind: 'user' }` 存在；新增测试必须同时覆盖「接口 200」与「转录可见」两件事，否则这类静默丢失会再次通过验证。

**复发提示.** 凡是「宿主没画出来」的问题，先看宿主**分类函数**用哪个字段决定是否展示，而不是先怀疑数据没到。数据到了但没画出来，说明我们给宿主的是一个它认得但不当人类消息的 kind。

## 2026-12-01 右栏对话发不出去、也不同步：宿主服务只从子上下文绑了一次，静默没绑上

**症状.** 右栏列能显示，但输入「测试」点发送，红字是 `That conversation is not open in this window right now: switch to it once, then send again.`，历史也不跟随当前会话。用户的原话是「我发送不了内容，而且貌似没和当前会话同步」。

**根因.** 宿主半解析服务的方式错了，两处叠加：
1. `sessions` 只绑了一次，而且绑在拿不到 `inject` 的上下文上：`bindSessions(target)` 的调用点是 `install(child)`，那个 `child` 来自 `anyCtx.inject(['webServer'], …)`，它**自身没有 `inject` 方法**，函数第一行就 return —— 于是 `sessions` 永远是 `undefined`，`/events` 只能报 unbound。
2. `agents` 用属性式读法 `(ctx as { agents }).agents`：cordis 的服务要 `ctx.get('agents')`（`dsh-better-sidebar` 全程就是 `ctx.get("agents")`），属性上根本没有 —— `promptFor` 恒 miss，`/send` 只能报 503。
两处 miss 又都被压成同一句「那个会话没打开」，于是「服务没解析到」被 UI 伪装成了「会话没在窗口里」。

**修法.**
- `serviceOf('sessions' | 'agents')`：先 `ctx.get(name)`（官方读法），再读属性兜底，结果缓存在本地 `services`。
- `bindServices(anyCtx)` 在**根 ctx** 上调用一次——根 ctx 一定带 `inject`——再在 `install(child)` 里调一次；`inject(['sessions','agents'], child => rememberServices(child))` 只作为补充来源。
- `idCandidates(sessionId)`：同一个窗口的会话 id 有裸 uuid 与 `session-<uuid>` 两种写法，两种都试；DOM 读到的排第一。
- miss 不再返回 `undefined`，而是 `ChatApiMiss { miss }`，路由把原因原样写进 503 的 `message`，`logBoot(bootRoot, 'chat-miss', id)` 记下试过的 id。
- 客户端：发送成功后立刻重拉一次日志（`useChatLog(sessionId, version)` + `bumpVersion`），不让输入框清空后到下一个 tick 之间空着；发送失败把会话 id 附在红字后面，两种失败一眼可分。

**防线.** `tests/chat-api.test.ts` 断言 miss 会带出原因（`no agents service`、`No live conversation matches`）；`tests/ui.test.ts` 断言 `function useChatLog\(sessionId, version\)`、`bumpVersion(function (count) { return count + 1; })`、失败文案含会话 id，并直接读 `src/index.ts` 断言 `bindServices(anyCtx)` 与 `logBoot(bootRoot, 'chat-miss'`。

**复发提示.** 上一轮的防线只断言了 slot 注册与 `closest('[data-conversation-session]')`，挡不住「服务拿不到」这类静默 miss。凡是「A 没拿到 → UI 说 B 不存在」的分支，都必须把 A 的缺失单独写成一条原因。

## 2026-12-01 对话列把整页撑起来：`height: 100%` 在内容高度的父级上等于 `auto`

**症状.** 右栏对话出现后，它的高度不等于知识库的可视高度；滚动条长在整页上，往下翻的时候整个知识库跟着滚，列自己的滚动条从不出现。用户的原话是「聊天框的高度应该和原本的知识库的高度一样，滚动条在右边栏内，而不是全局滚动条」。

**根因.** 宿主给视图的那层槽位是**内容高度**的（`height` 为 auto），所以视图根上的 `height: '100%'` 解析成 auto：列里的消息越多，根就越高，滚动跑到文档上。百分比高度只在「父级有确定高度」时有意义，而这里没有——上一版正是用百分比表达的，所以它既没报错也没生效。

**修法.** 改成量出来的高度：
- `useShellHeight(shellRef)` 从自己的节点往上找**真正滚动的那一层**（最近的、computed `overflow-y` 为 `auto`/`scroll` 的祖先；都没有就用视口高度减去本节点的 `getBoundingClientRect().top`），把视图根钉成该像素高度，并在挂载期间给它设 `overflow: 'hidden'`（没有滚动祖先时给 `documentElement` 设），卸载时全部还原。
- 用 `ResizeObserver`（无则退回 `window.resize`）跟随窗口尺寸；`minHeight: 260` 只在还没量到高度时兜底。
- `KbChatDock` 显式 `height: '100%'`、`minHeight: 0`，日志区 `overflow-y: 'auto'` + `overscroll-behavior: contain`，页面列也 `height: '100%'` + `overflow: 'hidden'`，所以滚轮和滚动条都留在这 360px 列里。

**防线.** `tests/ui.test.ts` 断言源码含 `function useShellHeight(shellRef)`、`host.style.overflow = 'hidden'`、`ResizeObserver`、`overscrollBehavior: 'contain'`，并断言高度兜底写成 `minHeight: shellHeight > 0 ? 0 : 260`——「有百分比高度」这种写法本身就不再被允许。
## 2026-12-01 右栏对话一直没出现：视图拿不到会话 id，宿主 pane 也拿不到会话

**症状.** 输入条已经按预期藏掉、页面正常显示，但右侧始终没有对话栏。没有报错、没有空面板，页面上什么都没多出来。用户的原话是「右边还没有加上去对话框侧边栏，要代码工作台那样的有侧边栏聊天框」。

**根因（两层，缺一层都解释不了为什么是「完全没有」）.**
1. **视图根本没有会话 id**：宿主 `conversation.view` 的 props 只有 `{inspectCall, viewRequest, openView, completeViewRequest}`（conversation.js:20705-20712）。上一版 `KbView(props)` 里 `useChatDock(ctx, props && props.sessionId)` 的第一行就是 `if (!sessionId) return undefined;`，于是官方 `openResource` **一次都没有被调用**——静默失败，最容易被当成「API 没生效」。
2. **就算调用了，pane 里也画不出对话**：`sidebar.right.pane.tab` 的正文 props 是 `{entryKey, hookContext}`（SidebarRight.tsx:220），`hookContext` 只有 `{tabId, shortcuts, title, fullscreen, active, signal, actions, useStore, useTabNavigation}`——没有 `sessionId`、没有 `useTabInfo`/`useResource`/`SessionProvider`，而 `sidebar.chat.conversation` 这个槽名在 asar 里根本不存在。上一版 `KbChatTab` 因此恒走 `if (!SessionProvider || typeof renderSlot !== 'function') return null;`。

**试过但放弃的路.** 用 `sidebarRight.openResource` + 自建 `dshaikbchat` tab type + resource provider（`sessions.retain`）把宿主对话搬进 pane。失败因为 pane body 拿不到会话，宿主也没有公开「把某个会话的对话渲染成组件」的入口：`app.asar` 是 209MB 单文件、无 `.d.ts`、无 unpacked 目录，形态上就没有这个导出。

**修法.** 对话改成**视图自己的右栏列**（`KbChatDock`，360px，可收起），数据自取：
- 会话 id 从挂载点往上找 `closest('[data-conversation-session]')`（宿主把 id 挂在对话根上，conversation.js:20603），首帧属性可能晚一提交，所以 400ms 后重试一次。
- 历史走本插件新路由 `GET /api/v1/aikb/chat/events?sessionId=…`：宿主半用 `ctx.sessions.get(id).snapshotEvents()`，就是对话页正在渲染的那条 live 日志；只投影 `user/message`（data 本身是 message）与 `assistant/message`（在 `data.message`）两类，丢掉工具调用与增量事件，只留尾部 80 条、单条截断 4000 字。
- 发送复用 `POST /api/v1/aikb/chat/send` → `agent.followup(...)`，与 composer 同一条路径。于是两侧读写的是同一段历史，不是两份。
- 轮询 1200ms；失败的轮询保留屏幕上已有消息、只显示错误，不清空列。
- 同时删掉 tab type、resource provider、`sidebarRight` 依赖，`inject` 从 `['slots','sidebarRight']` 收敛为 `['slots']`。

**防线.** `tests/ui.test.ts` 断言：`inject` 恰为 `['slots']`；注册的槽名只有 `conversation.view` 与 `settings.section`；`effects` 为空；源码含 `function KbChatDock(props)`、`'data-dsh-aikb-dock': ''`、`closest('[data-conversation-session]')`、`var CHAT_POLL_MS = 1200;`、`chatPost('/send'`，且不含 `sidebarRight`、`sidebar.right.pane.tab`、`useChatDock`、`KbChatTab`、`registerChat`。`tests/chat-api.test.ts` 断言 `/events` 只接受 GET、坏 sessionId 回 400、只投影两类消息、只留尾部 80 条，以及**读不到日志时回 503 `kb.chat.unbound` 而不是空历史**——空列与读不到在界面上长得一模一样，必须由服务端区分。`tests/_probe-panel.mjs` 仍会打印本轮 BUILD 标签，用来确认装的到底是哪一版客户端。

---

---
## 2026-12-01 知识库页底部始终有宿主输入框：它是每个视图共用的单槽

**症状.** 要求是「知识库页不要下面的输入框，对话显示在右侧」。第一版改完，输入条还在；第二版改完更糟：知识库视图**整片空白**（只有一片底色），宿主输入条也还留着。

**根因（两个，互不相干，必须分开记）.**
1. 输入条不是视图的一部分：`ConversationContent` 在 `scrollBody` 里固定渲染 `[Views(), composerSeat]`，`composerSeat` 带 `data-composer-seat`（conversation.js:20592）。所以**同一会话的每个视图下面都有同一条输入条**，宿主没有按视图开关它的接口；它又是单槽（`conversation.composer.bar`），按名字注册就等于抢所有权——顶栏 View 全消失，这条前面记过两次。
2. 空白不是样式问题，是**布局链条断了**：第一版为了给 `:has()` 一个抓手，在视图根与页面之间又插了一层 `flex: '1 1 0'` 的 div。宿主给视图根的那份高度没有再传下去，页面高度塌成 0——看起来与「页面根本没挂载」完全一样；而 `:has()` 那条规则即使命中，也救不回一个零高度的盒子。

**修法.** 
1. 藏输入条改成**顺着自己的节点往上找**：`node.closest('[data-conversation-content]')` → `querySelector('[data-composer-seat]')`，拿到宿主那一个节点后直接 `seat.style.display = 'none'`，组件卸载时把原值写回。不依赖 `:has()` 支持、不依赖样式表能否活过宿主 CSP、也不依赖属性名在某个宿主版本里叫什么；查找从本页的节点出发，所以别的视图的输入条碰不到。
2. 布局回到**单层根**：`KbSurface` 只渲染一个 div（`display:flex; flex-direction:column; flex:'1 1 auto'; minHeight:260; height:'100%'`），页面直接在它下面。`minHeight: 260` 是兜底：上面链条再怎么塌，页面也在屏幕上、可诊断，而不是一片看不出原因的空白。
3. 右栏对话改成 `useChatDock` **单向打开**：`sidebarRight.openResource` 返回 `void`（sbr-service.ts:242、:379），拿不到可关闭的句柄，所以只开、不假装能收（`closeTab` 收的是宿主发出去的 tabId，按 address 关不掉）。打开失败只 `console.warn`，不影响页面。

**防线.** `tests/ui.test.ts` 断言源码含 `'data-dsh-aikb-shell': ''`、`SEAT_HOST_SELECTOR = '[data-conversation-content]'`、`seat.style.display = 'none'`、卸载还原的那一行 `return function () { seat.style.display = before; };`、`minHeight: 260`、`pane.openResource(chatAddress(sessionId), { kind: CHAT_KIND, revealIfOpened: true })`，且不含 `data-dsh-aikb-band` 与 `data-composer-seat': ''`（只隐藏，不接管节点本身）。

**复发（同日，根因见上一条）.** 本条修法 3 的 `useChatDock(ctx, sessionId)` 从未执行：视图 props 里没有 sessionId，函数第一行就 return 了。而当时的防线照样通过——它断言源码里**写了** `pane.openResource(chatAddress(sessionId), …)`，这只能证明调用写在文件里，不能证明运行时会走到。教训：源码断言挡的是「被改回去」，挡不住「从未走到」。所以新方案在会话 id 还没拿到时，列里显示「正在定位当前会话…」而不是留白，并把轮询失败显示在列上——把静默失败变成一个看得见的状态。

**顺带修的测试脚手架.** `tests/ui.test.ts` 的假 React 原先用一个全局 `states` 数组，所有组件共用同一串 index——视图里增减一个 hook 就会把设置页的 `draft` 换成别的组件的值，报 `Cannot read properties of undefined (reading 'map')`。现在按组件身份分桶（`hookStates` / `effectSlots` 以组件函数为 key，渲染前后保存与恢复 cursor），与 React 的 hook 表一致。

---

## 2026-12-01 知识库视图又消失：注册 conversation.content 抢走了宿主的槽位所有权

**症状.** 为了把知识库页和对话左右并排，视图里先 `renderFactorySlot('conversation.content', …)` 抛 `SlotOwnershipError: recursive render of factory 'conversation.content'`；改成自己 `registerFactory({name: 'conversation.content', …})` 加 `useFactorySlot('kbSplit', NO_BODY)` 之后不再抛错，但**顶栏 View 条里的「知识库」整个没了**——和之前接管 `conversation.composer.bar` 时一模一样的症状。

**根因.** 一个槽名只能由**一个**父 entry 的 `children` 表声明。`conversation.content` 本来就是 ui-conversation 那条 entry 声明的工厂：插件再 `registerFactory` 一个同名条目，等于把所有权从 ui-conversation 手里抢走，那条 entry 激活失败（`registerFactory` 抛错也不报给视图，只是让宿主那半静默 pending），于是它下面所有视图——包括插件自己的 `conversation.view`——一起从 View 条消失。递归守卫只是这个错误的**表层**：它拦的是「视图里再渲染同名工厂」，真正不能碰的是**这个名字本身**。

**修法.** 撤回 `registerFactory`、撤回 `inject('conversation.content')`、撤回视图里的 `renderFactorySlot`，视图恢复成「只注册 `conversation.view` + `settings.section`」；并排改回右栏停靠：右下角药丸（`data-dsh-aikb-band`）用 `sidebarRight.openResource` 打开本插件自己的 `dshaikbchat` 标签类型，收起时 `closeTab`。**内嵌宿主对话这条路在同进程里不可行**：想并排就必须声明宿主的槽名，声明了就丢视图。要并排只能像 dsh-chat-split 那样走 `shell.overlay` 帧级浮层，而不是动 `conversation.content`。

**防线.** `tests/ui.test.ts` 三条源码断言：不含 `registerFactory(`、不含 `inject('conversation.content'`、不含 `renderFactorySlot(`；`exports.inject` 断言为 `['slots','sidebarRight']`；注册名恰为 `['sidebar.right.pane.tab','conversation.view','settings.section']`；除 view / settings 外只允许 `sidebar.right.pane.tab` 这一个本插件自己的槽名。**同类问题第二次出现**（第一次是 `conversation.composer.bar`），旧防线只断言了「不碰 composer 链」，没有断言「不碰任何宿主槽名」，这次补上。

---

## 2026-12-01 知识库页接管宿主输入条，结果对话页多出一条空槽、知识库视图时有时无

**症状.** 按「知识库页不要输入框」的要求，给 `conversation.composer.bar` 注册了一个渲染 `null` 的组件（id `dsh-aikb-input`）。此后：对话页输入框下面多出一条约 68 px 的空白；知识库页的输入框仍在；再过一次重启，顶部 View 栏里的「知识库」干脆没了。

**根因.** 宿主的输入条是**每个视图都会渲染**的单槽：`ConversationContent` 把 `renderSlot('conversation.composer.bar')` 放进所有视图共用的 `scrollBody`，没有按视图区分的条件。所以「只在知识库视图里隐藏」在单槽层面无法表达，注册即全局生效。同时，插件在 desktop profile 里是以**动态 cordis 包**装载的，`guard.ts` 会给它每一次非 chain 槽注册分配一个全局唯一的影子优先级（「Later registrations sort first」），插件的注册因此进入同一本槽位账本，跟宿主视图的可见性排序混在一起——多一条注册就可能改变顶栏显示哪些视图。

**修法.** 撤回 `conversation.composer.bar` 注册，知识库视图不再碰任何宿主视图共有槽位；页面只在右下角留一个浮动按钮（`data-dsh-aikb-band`），点开把本会话对话停靠到右侧（`sidebarRight.openResource`），再点一次收起并关掉本轮打开的标签（`dropChatTab`，只关自己开的那一个）。另外两处防御：`apply()` 先取 `slots`，`registerChat` 包在 try/catch 里，任何聊天半途失败都不会连带丢视图；设置页（`settings.section` 在设置窗口与会话标签里都会被渲染）用 `hideWhenOffscreen()` 在所在面板不可见时移出屏幕。

**防线.** `tests/ui.test.ts` 断言注册名恰为 `['sidebar.right.pane.tab','conversation.view','settings.section']`、源码不含 `conversation.composer.bar`、含浮动按钮定位与 `hideWhenOffscreen`；新增「聊天半途抛错仍要注册视图」用例（fake `effect` 一律抛出）。

**试过无效.** 想靠 `slots.spec(name).kind` 判断是否 chain 槽来避开优先级分配：宿主对未知槽返回 undefined，而 composer.bar 的 spec 在插件注册时可能尚未声明，判定不可靠。想直接读 app.asar 里的 slots 核心实现：它在 `dsh-client-ui-renderer` 的 `src/client/scoped-slots.tsx`（不是单独的 slots 包），asar 只能由宿主进程读成员。

## 2026-12-01 知识库页整体消失，顶栏没有「知识库」

**症状.** 重启后对话页的输入框恢复了，但顶部 View 栏里找不到「知识库」，整个视图都没了。

**根因.** `apply()` 里先调用 `registerChat(ctx)`，它会同步读取 `ctx.resources` / `ctx.sidebarRightTabs`。`exports.inject` 只声明了 `slots`，这两个服务在 apply 时可能尚未装载：property access 抛 `MISSING_SERVICE`，apply 中断，后面的 `conversation.view` 与 `settings.section` 都没注册——症状与「视图整块消失」完全吻合。宿主侧的 chat 路由与工具都正常（`POST /api/v1/aikb/chat/send` 返回 503 而不是 404，说明 host 半跑的是新代码）。

**修法.** 每个 chat 半注册前先检查服务是否存在，缺哪半就丢哪半，不再影响视图注册。判定不能靠裸属性读取：宿主对未在 `inject` 声明的服务名**直接抛错误**（`dsh-cordis-host-runner` 的 `sandboxContext`：`service "<name>" is not injected. Declare it: inject: [...]`），一次 `!ctx.sidebarRightTabs` 就足以让 apply 中断。改为 `service(ctx, name)`：优先 `ctx.get(name)`（宿主明说这是「答案而非抛错」的查询入口），回退裸读，外层 try/catch 兜底。

**防线.** `tests/ui.test.ts` 新增用例：给一个只有 `slots`、没有聊天服务的 ctx 调 `apply`，且 `resources` / `sidebarRightTabs` 的 getter 一读就抛，断言 `conversation.view` 仍然被注册。

**复发（同日，重启后仍无视图）.** 客户端半已改成只走 `ctx.get`、`inject` 收敛为 `['slots','sidebarRight']`，探针（`tests/_probe-panel.mjs` 用真实客户端文件 + 伪造 `__ModuleLoader__`）证明源文件会注册 `conversation.view`；host 半的 `POST /api/v1/aikb/chat/send` 返回 503（不是 404），说明 host 在跑。因此嫌疑转到「客户端 bundle 有没有被装进这一版 web 图」。已排除：`package.json` 的 `dsh.client` 形态（与官方 `dsh-client-ui-commands` 一致）、`dsh.profile.bundles` 列表（`dsh-aikb` 在列）、asar 内部过滤分支（成员不能直接读，`temp/asar` 里也没有 client-modules 本体）。下一步靠启动追踪日志 `[dsh-aikb] aikb-client 2026-12-01b loaded`（`client/kb-panel.js` 顶部）判定客户端半是否执行。

---

## 2026-12-01 知识库页接管了对话页的输入框

**症状.** 打开「知识库」视图后一切正常；切回普通对话页，底部输入框消失，用户无法继续对话。

**根因.** 为了在知识库页隐藏宿主的聊天框，面板往链槽 `conversation.composer` 注册了一个 `select` 恒为真的条目。链槽的条目按 **owner（会话）** 生效而不是按视图生效：只要会话里挂载着知识库视图，这个 select 就对该会话的所有视图成立，对话页的输入框同样被替换掉。

**修法.** 不再触碰 composer 链：知识库页自带一行输入框，提交走插件路由 `POST /api/v1/aikb/chat/send`，宿主侧用 `ctx.agents.get(sessionId).followup(...)` 投递到同一会话；回复流用 `sidebarRightTabs` + `sidebar.right.pane.tab` 开在右栏。

**防线.** `tests/ui.test.ts` 断言面板源码不含 `inject('conversation.composer'`，且注册列表里没有 `conversation.composer`；`tests/chat-api.test.ts` 锁定路由的 200/400/404/405/409/413/503 各分支。

**试过但不行.** `ctx.subagent.sendMessage` 只对子代理树成员放行（非树成员抛 UNAUTHORIZED），插件不能拿它投递；composer 链也无法「只对某个 view 生效」。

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
