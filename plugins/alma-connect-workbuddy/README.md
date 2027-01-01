# Alma Connect WorkBuddy

把本机 **WorkBuddy**（国内 / 国际）登录态接到 Alma，在模型选择器里直接用 WorkBuddy 目录里的大模型。

设计参考 [dsh-connect-workbuddy](https://github.com/dingminhua/dsh-connect-workbuddy)，但走 Alma 的 **provider 插件** 契约（`context.providers.register` + OpenAI-compatible SDK + 自定义 `fetch`）。

## 功能

- 双供应商：`WorkBuddy (CN)` → `copilot.tencent.com`，`WorkBuddy (Global)` → `workbuddy.ai` / `codebuddy.ai`
- 自动读取 `~/.dsh/workbuddy-vault/{cn,global}/*.json`（与 dsh 插件共用 vault）
- 启动时 / 手动刷新上游 `/v3/config` 模型目录
- 请求前自动补齐 WorkBuddy 网关所需 header 与 system 头
- access token 临期或 401 时走 `/v2/plugin/auth/token/refresh` 续期并写回 vault
- 命令：重载凭据、状态、选择 CN/Global 账号

## 前置条件

1. 本机已安装并登录 **WorkBuddy 桌面端**
2. 建议已在 DSH 安装并启用过 `dsh-connect-workbuddy`（它会把解密后的账号写入 vault）
3. Alma `>= 0.1.0`

> 当前机器若只有加密的桌面 auth 文件、没有 vault，本插件读不到 token。先在 DSH 里装一次 dsh-connect-workbuddy，或把明文 vault 文件放到 `~/.dsh/workbuddy-vault/cn/`。

## 安装

插件目录：

```text
~/.config/alma/plugins/alma-connect-workbuddy/
```

文件：

```text
manifest.json
main.ts
lib/types.ts
lib/credentials.ts
lib/models.ts
lib/client.ts
README.md
```

装好后：

1. 打开 Alma → **Settings → Plugins**，确认 `Alma Connect WorkBuddy` 已启用并授予网络 / 读文件权限  
2. 或调用刷新：`POST /api/plugins/refresh`  
3. **Settings → Providers** 里应出现 `WorkBuddy (CN)` / `WorkBuddy (Global)`  
4. 点 Connect / 或命令面板运行 `WorkBuddy: Reload Credentials`  
5. 聊天模型选择器里选例如 `deepseek-v4.1-flash`

## 设置项

| Key | 说明 |
| --- | --- |
| `vaultRoot` | vault 根路径，默认 `~/.dsh/workbuddy-vault` |
| `cnAccountId` | 国内优先账号 id |
| `globalAccountId` | 国际优先账号 id |
| `privateData` | `on`（推荐，声明私有）/ `off` |

## 工作原理（简图）

```text
Alma chat
  → provider getSDKConfig()
      baseURL = https://copilot.tencent.com/v2   (CN)
      fetch   = 自定义包装
  → OpenAI SDK POST {baseURL}/chat/completions
  → 自定义 fetch：
      · Bearer + X-User-Id / X-Domain / X-Conversation-* …
      · messages 保证以 system 开头
      · 401 → refresh → 重试
  → WorkBuddy 上游 SSE
```

## 风险与免责

- **非官方客户端**路径，上游可能随时收紧；账号风险自负  
- 每次调用消耗**你自己** WorkBuddy 账号额度  
- 与腾讯 / WorkBuddy / DeepSeek 官方均无关联  
- 请优先使用官方 WorkBuddy 客户端；本插件仅供个人学习与自用集成

## 和 dsh-connect-workbuddy 的差异

| | dsh-connect-workbuddy | alma-connect-workbuddy |
| --- | --- | --- |
| 宿主 | DeepSeek Harness | Alma |
| 体积 | 完整 UI / 账号池 / 签到 / 生图视频… | 精简：provider + 凭据 + 模型 + 对话 |
| 凭据 | 自管 vault + 桌面扫描 + 扫码登录 | **读取**已有 vault（可配置路径） |
| 协议 | 自研 pi-ai adapter | Alma openai-compatible + custom fetch |

需要账号池、签到、积分胶囊等完整能力时，请继续用 dsh 插件；Alma 侧只负责「把模型接到对话」。
