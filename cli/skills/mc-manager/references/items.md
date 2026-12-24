# 物品草稿与预览

未指定服务器就省略 `--server` / `serverId`，无需登录。指定服务器则先按[在线查询](commands.md)核对目标，两次调用都加 `--server native:12 --profile home` 或在 MCP 参数顶层加 `"serverId":"native:12"`（换成实际目标）。不要把 ID 放入草稿。

## 给 Alex 设计一把彩虹名称、锋利 255 的下界合金剑

| CLI | MCP 工具 | MCP 参数 |
| --- | --- | --- |
| `mcman item search 下界合金剑 --json` | `mcman_item_search` | `{"query":"下界合金剑"}` |
| `mcman item preview --file - --json` | `mcman_item_preview` | `{"draft":{...}}` |

1. 用中文、英文或注册表 ID 搜索。从 `data.items` 核对 `id` 和名称。默认 10 条，`limit` 最多 50，按 `offset` 翻页。多个可能匹配先确认，不猜 ID。
2. CLI 把下方对象以 UTF-8 JSON 传入标准输入，或用 `--file sword.json`（上限 1 MiB）。MCP 把下方对象替换上表的 `{...}`，作为 `draft` 的值，不传字符串或文件名。

```json
{
  "itemId": "minecraft:netherite_sword",
  "player": "Alex",
  "amount": 1,
  "name": "星河",
  "rainbow": true,
  "enchantments": [{"id": "minecraft:sharpness", "level": 255}]
}
```

## 字段与核对

- 必填 `itemId` 为图鉴内非空气物品的完整 ID；`player` 为 3–16 个英文字母、数字或下划线，不接受选择器。`amount` 为 1–64 的整数，默认 1。`enchantments` 使用不重复的附魔 ID 和 1–255 的整数等级。
- 可选 `name` 最长 128 字符，`lore` 是用 `\n` 分行的字符串，最多 16 行，每行最多 256 字符，行内不含控制字符。`color` 用预设色如 `#ffaa00`；`rainbow` 按字着色。`bold`、`italic`、`underline`、`strikethrough`、`unbreakable`、`hideTooltip` 均为布尔值。不加其他字段。
- 检查两步 `data` 中的 `catalogSource/serverId/version` 一致；内置为 `builtin`、`null`、`26.3`。旧版或未知版本图鉴可搜索，但自定义命令仅对支持的 Java 1.21.5 及更新版本生成。图鉴准备中按[错误处理](commands.md)有限重试。
- 原样复制 `data.command`，不加斜杠、不自行转义或执行。核对玩家、物品、数量、`bytes` 与 `limitBytes`（512 UTF-8 字节）。超限只预览，不截断；可建议缩短名称、描述或减少附魔，经用户同意后再预览。说明 `warnings` 中的互斥或适用性问题，不擅自改附魔。
- `canDeliver:false` 时展示 `blockReasons` 并停止。`true` 仅表示可进入人工确认，不代表已经发送。

## 受控发放

1. 只有明确的实际发放请求才进入此流程。核对面板、账号、实例名称和完整 ID、玩家、物品与数量；存在歧义先问用户。仅限已显式启用发放的管理员会话、运行就绪且无需恢复的原生实例。不能从离线或 MCSManager 预览转发。
2. 使用目标实例图鉴重新预览，展示版本、完整命令、字节和警告。要求 `canDeliver:true` 且 `previewId` 未过 `expiresAt`（最多 5 分钟）。更改任何草稿字段、实例或登录都要重新预览。不可跨 CLI、MCP 或不同 MCP 进程复用标识。
3. MCP 仅调用同一会话的 `mcman_item_give`，参数仅为 `{"previewId":"本次返回的标识"}`，由可信宿主展示表单供用户本人确认。不要传 `command`、`confirm` 或代答。若缺少可信表单或写工具，说明未发送，请用户自行在 CLI 重新预览或使用面板。
4. CLI 模式由用户本人在交互终端运行 `mcman item give --preview <previewId> --profile home`，阅读核对信息后自行决定是否确认。不要通过管道、模拟终端或其他方式替用户输入。默认登录不开放发放，只有用户可自行决定是否在管理员登录时添加 `--enable-item-give`。
5. 一次预览只可尝试一次。拒绝、取消、超时、失效或异常时停止，不换工具重发。`DELIVERY_UNKNOWN` 或失去回执可能已提交，必须先人工检查实例终端。成功只报告“命令已发送，请在实例终端核对”，不声称玩家已收到。
