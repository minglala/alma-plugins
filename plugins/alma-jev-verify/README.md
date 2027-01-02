# alma-jev-verify

Alma 移植版 [dsh-jev-verify](https://github.com/minglala/dsh-plugins/tree/main/packages/dsh-jev-verify)。

决策库（`vendor/`）直接来自 dsh 插件，宿主接线换成 Alma 的 `context.tools.register`。

## 工具

| 工具 | 作用 |
| --- | --- |
| `jev_decision` | 一次并行提出最多 25 个类型化问题 |
| `jev_choose` | 给 2–10 个方案打分排序 |
| `jev_batch` | 同一组判定跑 1–20 条文本，出表格 |
| `jev_usage` | 本机实测用量（不编造供应商余额） |
| `jev_providers` | 后端清单 |
| `jev_verify` | 冻结基准，真实 API，不要当日常工具 |
| `jev_guard_scan` | 确定性危险命令扫描，不打 API |

## 配置

默认后端跟本机 dsh 一致：`google-decisions` / `gemini-decision-2`，读环境变量 `GEMINI_API_KEY`。官方 TypeSafe key 在本机返回 401，所以没拿它当默认。

也可以在插件设置里改 `provider` / `baseURL` / `model` / `apiKeyEnv`。

dsh 的设置卡、输入框胶囊、执行前自动拦截没有搬。自动预判挂在 `chat.message.willSend`。看板默认不挂工具栏，设置 `boardEnabled` 为 true 并刷新插件后才显示；也可用命令 `Jev: Dashboard` 临时打开。账本写在插件自己的 `jev-usage.json`。

