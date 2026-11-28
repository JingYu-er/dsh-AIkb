# Reading guide

只放计数，不放叙述。数据来自 2026-11-28 的 `npm test`、`npm run test:size` 与 `git ls-files`；每次改动后同步。

| 指标 | 当前值 | 来源 |
| --- | --- | --- |
| 版本 | `0.2.0` | `package.json` |
| 工具 | 21 | `src/tools/*.tool.ts` |
| 测试文件 | 49 | `tests/*.test.ts` |
| 套件 | 27 | `npm test` |
| 通过 / 失败 | 395 / 0 | `npm test` |
| 客户端 | 425 行 | `client/kb-panel.js` |
| 宿主 HTTP 路由 | 0 | `src/`（面板走 iframe `:7341`） |
| 独立 UI server 路由 | 38 | `scripts/kb-ui.mjs` |
| npm 包文件 | 402 | `npm pack --dry-run` |
| npm 包压缩 | 516,192 B（504.1 KiB） | `npm pack --dry-run` |
| npm 包解包 | 2,222,324 B（2,170.2 KiB） | `npm pack --dry-run` |
| 仓库跟踪文件 | 180 | `git ls-files` |
| `dist/` 占用 | 2,708 KiB | `du -sk dist` |

包体上限由 [`scripts/pack-size.mjs`](../scripts/pack-size.mjs) 检查：压缩 ≤ 1,500,000 B、解包 ≤ 5,000,000 B、文件数 ≤ 600。