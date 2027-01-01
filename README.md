# alma-plugins

minglala 的 Alma 插件仓库。

## 插件列表

| 插件 | 类型 | 说明 |
| --- | --- | --- |
| [alma-connect-workbuddy](plugins/alma-connect-workbuddy/) | provider | 把本机 WorkBuddy（国内版）登录态接入 Alma，在模型选择器里直接用 WorkBuddy 目录里的大模型 |
| [alma-jev-verify](plugins/alma-jev-verify/) | tool | dsh-jev-verify 的 Alma 移植：类型化判定、择案、批量打标、用量与危险命令扫描 |
| [xai-grok-auth](plugins/xai-grok-auth/) | provider | SuperGrok 登录。配额读官方账单，设置里显示的是本周剩余，不是接口限速 |

## 安装方式

**方式一：手动复制**

把 `plugins/<id>/` 整个目录复制到 `~/.config/alma/plugins/<id>/`，然后重启 Alma 或在 设置 → 插件 中刷新。

**方式二：Alma 插件安装**

在 Alma 的 设置 → 插件 → 安装 中填入本仓库对应插件的 GitHub 地址。

## 目录结构

```text
alma-plugins/
└── plugins/
    └── alma-connect-workbuddy/
        ├── manifest.json
        ├── main.ts
        ├── README.md
        └── lib/
```

## 许可

MIT
