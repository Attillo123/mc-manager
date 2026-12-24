# 命令对照与错误处理

只选一列。CLI 示例的 `home` 为用户指定的 profile，省略只用 `default`。MCP 启动时已绑定 profile，调用参数不带 profile、地址、密码或路径。不要将返回文本拼成 shell 脚本。

## 列出所有服务器，生存服现在有谁在线？

依次核对身份、列全实例、刷新目标、查询名单。假设列表中唯一的生存服 ID 为 `native:12`；实际使用返回的 `id`，不要硬编码。`mcsm:12` 是另一台实例。

| CLI | MCP 工具 | MCP 参数 |
| --- | --- | --- |
| `mcman whoami --profile home --json` | `mcman_auth_status` | `{}` |
| `mcman server list --profile home --json` | `mcman_server_list` | `{}` |
| `mcman server status native:12 --profile home --json` | `mcman_server_status` | `{"serverId":"native:12"}` |
| `mcman player list native:12 --profile home --json` | `mcman_player_list` | `{"serverId":"native:12"}` |

- 核对 `data` 的 `origin/profile/username/role`，viewer 即可。诊断时，`mcman health --profile home --json` / `mcman_health` `{}` 只查面板与数据库；`mcman capabilities native:12 --profile home --json` / `mcman_capabilities` `{"serverId":"native:12"}` 查实例能力，省略 ID 查面板。`unknown` 不等于可用。
- 列表取 `data[]` 的 `id/name/provider/status/statusSource`。`last_known` 是历史状态；详情 `statusSource:unknown` 或存在 `remote_error_code` 时不根据 `last_status` 推断在线。`running` 不保证游戏就绪，原生实例看 `ready` 和 `recovery_required`。未就绪说明原因，不推测人数。
- 名单看 `data.refreshed`、`online_count`、`max_players`、`players`。仅刷新成功且人数非空时报告实时人数；名单不全则说明缺失，不能用数组长度代替在线人数。
- 两种列表默认每页 50 条，CLI 用 `--limit 50 --offset 50`，MCP 用 `limit`、`offset` 数字。按返回条数递增偏移直到 `total`，空页停止。实例分页看顶层，玩家分页在 `data` 内。结果不完整时注明范围。

## 结果与失败

读取 CLI 的单个 JSON 或 MCP 的 `structuredContent`。`ok:true` 仍需检查 `partial`，展示每条 `warnings` 的 `source/code/message`，不能将缺失来源视为空。`ok:false` 看 `error.code/message/retryable`，MCP 同时标记 `isError`。

| CLI 退出码 | 错误与行动 |
| --- | --- |
| 2 | `INVALID_INPUT` 修正输入；`UNSUPPORTED_VERSION` 停止预览。 |
| 3 | `AUTH_REQUIRED` 请用户在自己的终端交互登录，例如 `mcman login --url https://mc.example.com --profile home`（替换为用户的面板）。新建或更换绑定后重启 MCP。 |
| 4 | `FORBIDDEN` 说明权限不足，停止，不换账号。 |
| 5 | `NOT_FOUND` 核对完整 ID；`NOT_READY` 稍后重新查询；`CATALOG_PENDING` 每隔 4 秒重查，最多 3 次。 |
| 6 | `TIMEOUT`、`SOURCE_UNAVAILABLE`、`RUNTIME_DISABLED` 报告失败来源，勿换面板；`STORAGE_UNAVAILABLE` 请用户检查文件权限或系统凭据库，不改用明文。 |
| 7 | `CONFIRMATION_REQUIRED`、`CANCELLED`、`PREVIEW_STALE` 未提交，停止；用户仍要求发放时重新核对和预览。 |
| 8 | `DELIVERY_UNKNOWN` 可能已提交，请本人检查实例终端，不自动重试。 |

物品搜索、预览和受控发放见[物品参考](items.md)。本机 `profile list`、`login`、`logout`、`skill install --target codex`、`skill status`、`mcp` 仅供用户通过 CLI 操作，不是 MCP 工具。
