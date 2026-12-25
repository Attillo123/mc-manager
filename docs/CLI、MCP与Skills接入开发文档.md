# MC Manager：CLI、MCP 与 Skills 接入开发文档

状态：**M1.1–M1.4 已本地验收，M2 已通过模拟发放与隔离 Fastify 验证；未真实发放；npm 已发布 `mc-manager-cli@0.2.0`** · 基线：`main` / `946a57e`（已合入自定义物品生成器） · 2026-12-25

本文面向实现和验收人员。现有代码用相对链接标出；当前可用范围见第 6 节；未勾选阶段的命令、配置与工具仍为设计合同。首个版本必须支持自定义物品生成，不能只实现服务器管理。**生成命令和实际发放是两个独立动作。**

## 1. 交付目标

| 用户需求 | 首版 M1：查询与生成 | M2：受控发放 |
| --- | --- | --- |
| “列出所有服务器，生存服现在有谁在线？” | 合并两类实例，刷新目标状态，说明数据是否可信 | 不变 |
| “给 Alex 设计一把彩虹名称、锋利 255 的下界合金剑，只给我命令。” | 无需登录即可用内置 26.3 图鉴生成；也可按指定实例的图鉴生成 | 仍然不发送 |
| “把刚才那把剑发到生存服。” | 明确告知未发送，可交给现有面板人工核对 | 重新绑定原生实例图鉴，预览、确认、复查后提交一次 |

M1 用 `viewer` 即可完成全部在线业务查询。M2 不是默认开放全部管理员权限。任意控制台命令、数据库操作、文件写入、重启、恢复备份和用户管理均不在这两个里程碑内。

## 2. 现状与边界

默认部署见 [README](../README.md)、[Compose](../compose.yaml) 和 [Fastify 切换说明](./TypeScript-默认后端验收.md)。工具是安装在**用户或 Agent 所在机器**的面板客户端，不是运行 Minecraft 的服务。

```text
用户 / 脚本 ────────────→ mcman <子命令> ─┐
Agent ← 工作指南 SKILL.md                 ├→ 同一套 SDK → 面板 HTTPS /api/v1 → Fastify
Agent 宿主 ── stdio ──→ mcman mcp ───────┘        │                         ├→ Go Runtime
                                                └→ 本地图鉴 + 物品生成核心  └→ MCSManager Panel
React 物品编辑器 ──────────────────────────────────→ 同一物品生成核心
```

- 一个 npm 包、一个可执行入口。CLI 解析参数，MCP 解析结构化工具调用；二者不互相启动、不解析对方的控制台输出。Skill 指导选择和顺序，不保管凭据、不代替授权。
- 面板地址由部署者指定。只访问面板公开 API，不依赖 Docker、数据库、节点 API Key 或运行时令牌。保留 [服务端维护 CLI](../backend-ts/src/cli.ts) 的密码重置职责，不向客户端打包。
- 现有 [React API 客户端](../frontend-react/src/api/client.ts) 用于核对请求和 DTO，不直接引入浏览器运行环境。以 [OpenAPI 快照](../frontend-react/openapi.json) 和 [生成类型](../frontend-react/src/api/schema.d.ts) 为起点，单独核对原生实例手写类型；运行时按 Fastify 实际响应校验。M1 不要求修改后端，不承诺旧 FastAPI 回退环境具备所有能力。

### 建议目录与依赖

```text
cli/
  package.json, package-lock.json, tsconfig.json
  src/index.ts                 # bin: mcman；分派 CLI / MCP
  src/sdk/                     # HTTP、profile、会话、错误、双来源转换、物品用例
  src/commands/                # 参数、交互确认、表格或 JSON、退出码
  src/mcp/                     # stdio、工具登记、输入输出转换
  skills/mc-manager/
    SKILL.md                   # 产品使用指南，不是教人开发本仓库
    references/commands.md     # CLI、MCP 对照、返回字段与错误
    references/items.md        # 草稿、版本、预览、发放流程
  tests/                       # 合同、子进程、打包与回归测试
shared/item-core/              # 无 React、DOM、HTTP 依赖的纯 TypeScript 模块
```

沿用 Node.js `>=22 <25`、TypeScript、ESM 和 npm 锁文件。建议 Commander、Zod、官方 MCP TypeScript SDK 和 Node Fetch。先独立构建 `cli/`，不强制全仓迁移工作区。构建时将共享模块、所需类型和内置图鉴编入产物，不依赖用户机器上的仓库路径。公开包为 [mc-manager-cli](https://www.npmjs.com/package/mc-manager-cli)，可执行入口为 `mcman`。

## 3. 先确定 SDK 合同

### 3.1 登录与多面板

[认证实现](../backend-ts/src/users.ts) 使用 `mc_manager_session`，角色为 `viewer` / `admin`。首版沿用面板认证，不假定已有设备授权或个人访问令牌。

1. 用户在自己的终端执行 `mcman login --url https://mc.example.com --profile home`，交互输入用户名和隐藏密码。非交互环境不弹出密码提示；禁止把密码作为命令行参数、MCP 参数或对话内容。
2. SDK 调用 `POST /api/v1/auth/login`，显式管理此次登录返回的会话及过期时间，用 `GET /api/v1/auth/me` 验证身份后保存。不要读取浏览器会话。仅允许 HTTPS，开发时仅对回环地址允许 HTTP；不跨源转发凭据，不跟随登录重定向。
3. 普通配置只存 profile、规范化 origin、用户名等非敏感值；会话按 profile + origin + 用户隔离，首选系统凭据库。无可用安全存储时明确报错，不静默落盘为明文。CLI 和 MCP 通过同一存储接口读取，MCP 不永久缓存旧会话。
4. `--profile` 未传时只使用显式配置的 `default`，不猜测最近登录的生产环境。MCP 启动时固定 profile 和 origin，工具参数不能覆盖地址；配置被重新绑定时要求重启。离线生成不要求已有 profile。
5. `401` 停止并提示重新登录；`403` 不自动换账号。`mcman logout --profile home` 调用 `POST /api/v1/auth/logout` 并清理本地会话，即使网络失败也报告清理结果。当前注销接口清除 Cookie，不宣称已撤销全部设备会话。

后续如需长期无人值守或授权写入，另行设计可撤销、按实例和操作限定范围的令牌与服务端审计。客户端工具的可见性不是服务端权限。

### 3.2 统一实例 ID 和数据可信度

- 对外仅接受 `native:<原生ID>` 或 `mcsm:<面板服务器数字ID>`；后者不是节点 ID 或远端实例 UUID。`native:12` 与 `mcsm:12` 是不同实例。校验后再编码路径，不接受裸数字或任意路径。名称只用于搜索，同名必须消歧。
- 参考 [仪表盘](../frontend-react/src/DashboardPage.tsx) 并发获取两类列表，按来源保留结果。未启用 Runtime 不应导致节点列表消失。区别“无实例”“来源不可用”和“未启用”；无法确定时写明未知。部分成功返回 `partial:true` 和来源警告，两边均失败则报错，认证失败优先处理。
- [节点列表](../backend-ts/src/database.ts) 的 `last_status` 是历史值；[详情刷新](../backend-ts/src/nodes-store.ts) 需检查 `remote_status` 和 `remote_error_code`，即使 HTTP 200 也可能没有实时结果。[原生实例](../backend-ts/src/native-routes.ts) 保留 `state`、`ready` 和 `recovery_required`。进程运行不等于游戏已就绪。
- [玩家查询](../backend-ts/src/shared-game.ts) 原样保留 `refreshed`、`online_count`、`max_players`、`players` 和可用的 `message`。`refreshed=false` 或 `online_count=null` 时不能推断无人在线。不要把查询异常改成 `stopped` 或 `0`。

### 3.3 CLI、MCP 和 API 映射

下表 HTTP 路径统一省略 `/api/v1`。`N` = `/runtime/instances/{原生ID}`，`R` = `/servers/{面板服务器ID}`。除特别注明外均为 GET。所有面板命令支持 `--profile <name>`，查询和预览支持 `--json`。

| CLI：`mcman …` | MCP 工具 | SDK 数据来源 / 行为 |
| --- | --- | --- |
| `whoami` | `mcman_auth_status` | `/auth/me`，只返回面板标识和公开身份 |
| `health` | `mcman_health` | `/health`，面板与数据库健康不等同游戏在线 |
| `server list` | `mcman_server_list` | `/servers` + `/runtime/instances` |
| `server status <id>` | `mcman_server_status` | `N` 或 `R/status` |
| `player list <id>` | `mcman_player_list` | `N/players` 或 `R/players` |
| `capabilities [id]` | `mcman_capabilities` | SDK 综合已实现工具、部署能力、角色和实例条件；不是假设有同名 HTTP API |
| `item search <关键词> [--server <id>]` | `mcman_item_search` | 内置数据、`N/catalog` 或 `R/tools/options`，按名称或注册表 ID 搜索 |
| `item preview --file <草稿.json> [--server <id>]` | `mcman_item_preview` | 图鉴 + 本地生成核心，不调用执行接口 |
| `item give --preview <previewId>`（M2） | `mcman_item_give`（M2） | 确认并复查后，仅原生 `POST N/command`；见第 4 节 |

CLI 独有：`login`、`logout`、`profile list`、`skill install`、`skill status`、`mcp`、`--help`、`--version`。MCP 不提供修改本机配置、任意 HTTP 请求、任意路径读取或任意控制台命令的工具。实例查询工具接收 `{serverId}`；`capabilities` 可省略该字段，未验证的能力返回 `unknown` 而非 `true`。

路由核对：[入口和列表](../backend-ts/src/app.ts) · [节点详情](../backend-ts/src/nodes.ts) · [节点玩家](../backend-ts/src/shared-http.ts) · [节点图鉴](../backend-ts/src/catalog.ts) · [原生路由](../backend-ts/src/native-routes.ts)。

### 3.4 统一输出

普通 CLI 默认输出表格或简短说明，`--json` 的 stdout 只写一个 JSON 对象。成功为 `{ok:true,data,partial?,warnings?}`；失败为 `{ok:false,error:{code,message,retryable}}`。错误包含可行动的原因，不透传原始响应头、凭据或堆栈。例如：

```json
{
  "ok": true,
  "partial": true,
  "data": [{"id":"mcsm:12","name":"生存服","provider":"mcsm","status":"running","statusSource":"last_known"}],
  "warnings": [{"source":"native","code":"SOURCE_UNAVAILABLE","message":"未取得原生实例列表"}]
}
```

| 退出码 | 示例 | 客户端处理 |
| --- | --- | --- |
| 0 | 成功，含有可用数据的部分成功 | 必须展示 `partial` 和警告 |
| 2 | `INVALID_INPUT`、`UNSUPPORTED_VERSION` | 修正输入或选择受支持的版本 |
| 3 / 4 | `AUTH_REQUIRED` / `FORBIDDEN` | 登录 / 说明权限不足 |
| 5 | `NOT_FOUND`、`NOT_READY`、`CATALOG_PENDING` | 核对实例或稍后刷新；只允许有限次数的读取重试 |
| 6 | `SOURCE_UNAVAILABLE`、`TIMEOUT` | 报告失败来源；不切换到其他面板 |
| 7 | `CONFIRMATION_REQUIRED`、`PREVIEW_STALE`、`CANCELLED` | 未执行；重新核对或停止 |
| 8 | `DELIVERY_UNKNOWN` | 可能已提交，先人工核对，不自动重发 |

MCP 使用 stdio 完成 `initialize → tools/list → tools/call`。stdout 仅写协议消息，日志写 stderr。工具结果复用 SDK 对象作为 `structuredContent`，同时提供文本兼容结果；业务失败设置 `isError:true`，协议错误交给 MCP SDK。查询结果限量、分页，不能把完整图鉴塞入模型上下文。

## 4. 自定义物品生成器（必做）

### 4.1 复用现有实现，不让模型拼接游戏命令

现有 [生成器页面](../frontend-react/src/ItemGeneratorPage.tsx) 负责图鉴选择和发放，[编辑器](../frontend-react/src/CustomItemEditor.tsx) 负责草稿和交互。没有必要新建一个云端生成服务。按以下顺序提取共享代码：

1. 先固定 [生成器测试](../frontend-react/tests/item-generator.test.tsx) 和 [命令测试](../frontend-react/tests/custom-item.test.tsx) 中的输入输出样例。把 [customItem.ts](../frontend-react/src/customItem.ts)、[enchantmentCompatibility.ts](../frontend-react/src/enchantmentCompatibility.ts) 中的纯函数、常量，以及编辑器的 `initialDraft` 移入 `shared/item-core/`，原导入路径可暂时重新导出。
2. 核心提供 `supportsDataComponents`、`buildCustomGiveCommand`、`commandByteLength`、`enchantmentHints`、`enchantmentsConflict`。React 保留控件与剪贴板，SDK 负责加载图鉴、转换草稿和构造预览。禁止从 `.tsx` 导入 CLI，禁止独立维护第二套附魔表、转义或彩虹色算法。
3. 同步检查 [前端镜像](../frontend/Dockerfile) 的 `COPY`、[构建排除规则](../.dockerignore)、Vite 与 TypeScript 的目录边界，以及 [CI](../.github/workflows/verify.yml)。打包测试须在仓库外完成，防止本地相对路径掩盖缺失资源。

### 4.2 图鉴来源与操作矩阵

| 选择 | 图鉴来源 | 搜索 / 生成 | 发放（M2） |
| --- | --- | --- | --- |
| 不传 `serverId` | 随包的 [Java 26.3 items.json](../backend/app/data/minecraft/26.3/items.json) | 无需面板和网络 | 不允许 |
| `mcsm:12` | `R/tools/options` 的 `items` 与 `version` | 已登录用户，按实际图鉴 | 不允许，不能改用其他工具代发 |
| `native:survival` | `N/catalog` 的 `items` 与 `version` | 已登录用户，停服时有有效图鉴也可生成 | 只允许管理员、同一实例、版本一致、运行且就绪、已确认 |

- 搜索接收 `query`、可选 `serverId`、`limit`（默认 10，最大 50）和 `offset`；结果带注册表 ID、可用名称、图鉴来源和版本。排除 `minecraft:air`。候选不唯一时让用户选择；指定 ID 不存在时不选第一项代替。
- 指定实例后不可静默退回内置或相邻版本。参照 [版本缓存](../frontend-react/src/versionCache.ts)：`preparation=pending` 返回 `CATALOG_PENDING`，建议 4 秒后重查，最多 3 次；`failed` 或不可用给出原因。首次获取实例图鉴可能触发后端准备版本资源，不等同于向游戏发送指令。
- 搜索可展示已有图鉴；生成前调用 `supportsDataComponents`，按现有实现支持符合格式的 Java 1.21.5 起的 1.x 版本及 26.x 系列。旧版、未知或未识别格式拒绝生成，不做字符串大小比较。更换面板、实例或版本后，旧预览失效，必须重新校验草稿。

### 4.3 CLI 与 MCP 使用同一份草稿

如下 JSON 可保存为 UTF-8 `sword.json`。CLI 读取 `--file`，也支持 `--file -` 从 stdin 读取；MCP 直接收结构化对象，不要求 Agent 先写文件。

```json
{
  "itemId": "minecraft:netherite_sword",
  "player": "Alex",
  "amount": 1,
  "name": "星河",
  "rainbow": true,
  "bold": true,
  "lore": "生存服纪念品",
  "enchantments": [{"id":"minecraft:sharpness","level":255}],
  "unbreakable": true
}
```

```sh
# M1：前两条离线可用；第三条只读取实例图鉴，不发放
mcman item search netherite_sword --json
mcman item preview --file sword.json --json
mcman item preview --file sword.json --server native:survival --profile home --json
```

以下是 `mcman_item_preview` 的 `arguments` 示例，同一物品在 `home` 对应原生实例上预览：

```json
{
  "serverId": "native:survival",
  "draft": {
    "itemId": "minecraft:netherite_sword",
    "player": "Alex",
    "amount": 1,
    "name": "星河",
    "rainbow": true,
    "bold": true,
    "lore": "生存服纪念品",
    "enchantments": [{"id":"minecraft:sharpness","level":255}],
    "unbreakable": true
  }
}
```

SDK 使用严格 schema 拒绝未知字段。`itemId` 和 `player` 必填，`amount` 默认 1。对外数量和等级为整数，适配现有 `CustomItemDraft` 时转为十进制字符串。其他缺省字段按 `initialDraft` 填充。

| 约束 | 行为 |
| --- | --- |
| 玩家及物品 | 玩家名 3–16 位英文字母、数字或下划线，不接受选择器；注册表 ID 必须在所选图鉴中且非空气 |
| 数量与附魔 | 数量 1–64；附魔只能来自 `ENCHANTMENTS`、同一 ID 不得重复、等级 1–255 |
| 名称与描述 | 名称最多 128 个字符，描述最多 16 行、每行最多 256 个字符；沿用核心的换行规范化、控制字符校验和转义规则 |
| 样式 | 支持 `color`（现有色板）、`rainbow`、`bold`、`italic`、`underline`、`strikethrough`、`unbreakable`、`hideTooltip`；布尔值默认 false |
| 适用性与互斥 | 与页面一致，返回可读警告，不静默改附魔、不阻止合法生成，也不保证游戏内生效 |
| 命令长度 | 对最终不带 `/` 的 `give …` 计算 UTF-8 字节数。超过 512 字节仍可预览、复制，标明超出多少，禁止发送；不得自动截断 |

成功预览返回 `command`、`bytes`、`limitBytes:512`、`catalogSource`、`version`、`serverId`（离线为 `null`）、`warnings`、`canDeliver` 和 `blockReasons`。`canDeliver` 表示能否进入确认流程，**不代表已发放**。M1 始终为 false。M2 仅满足预检时额外签发 `previewId`、`expiresAt`。最小样例：内置图鉴，`{itemId:"minecraft:netherite_sword",player:"Alex"}` 应精确生成 `give Alex minecraft:netherite_sword 1`。

### 4.4 M2 发放：先预览，再人工确认，最后只提交一次

1. **预检**：仅在显式启用物品发放的 profile 中开放；MCP 默认不注册写工具。检查 `/auth/me`、`N`、`N/catalog`，必须为 `admin`、`native:`、同一 ID、`state=running`、`ready=true`、版本已知且完全一致，物品合法且不超限。不得从内置预览直接转为发放。
2. **绑定预览**：SDK 生成随机、短时（建议 5 分钟）、单次使用的预览标识，绑定面板、用户、实例、版本、完整草稿及命令。CLI 跨进程使用当前用户私有的短期存储，MCP 可使用会话内存；不跨模式复用标识。退出登录、过期、目标变化或草稿修改后需重新预览。预览标识本身不是用户授权。
3. **明确确认**：`mcman item give --preview <previewId> --profile home` 在交互终端展示面板、实例名和 ID、玩家、物品、数量、警告及完整命令。`mcman_item_give({previewId})` 要求宿主支持可验证的人工确认交互，例如 MCP elicitation；不支持时不开放该工具，转为人工在 CLI 重新预览或在面板操作。拒绝、取消、超时均不提交。不可用模型自行填写的 `confirm:true` 代替用户确认。
4. **复查与发送**：确认后重新查询身份、实例及图鉴，重建命令并对比预览。任何变化返回 `PREVIEW_STALE`。原子占用该预览，防止同一标识并发重复发送，然后通过现有 `POST /api/v1/runtime/instances/{id}/command` 发送 `{command: 核对后的命令, confirm: true}`。不接受调用方传入任意命令文本。客户端与 [Go 运行时](../runtime/internal/instance/manager.go) 的字节要求对齐，不能只检查 JS 字符串长度。
5. **回执**：收到 `success:true` 仅报告“命令已发送，请在实例终端核对”，不声称玩家已收到。断线、超时、5xx 或回执不可靠返回 `DELIVERY_UNKNOWN`，保持该预览不可再次提交，不自动重试、不切换工具重发。

现有 `/command` 是通用管理员接口，客户端复查不能保证跨客户端幂等，也不能在服务端限制这个会话只可发放物品。若要授予 Agent 独立的“仅发物品”权限，应先增加专用服务端接口，校验结构化草稿、目标版本、授权范围、确认及幂等键，再开放委托式执行。

## 5. MCP 接入与产品 Skill

### 当前离线接入（M1.2）

从仓库根目录执行以下命令。安装构建依赖需要 npm 缓存或网络；构建完成后，无需登录或联网。`sword.json` 使用第 4.3 节的草稿本身，不套 `draft` 字段。

```sh
npm --prefix cli ci
npm --prefix cli run build
node cli/dist/index.js item search 下界合金剑 --limit 10 --offset 0 --json
node cli/dist/index.js item preview --file sword.json --json
# 也可用管道输入 UTF-8 JSON（草稿文件或标准输入上限 1 MiB）
echo '{"itemId":"minecraft:netherite_sword","player":"Alex"}' | node cli/dist/index.js item preview --file - --json
```

MCP 宿主使用 `command = "node"` 和 `args = ["/绝对路径/cli/dist/index.js", "mcp"]`，安装本地包后也可用 `mcman mcp`。默认注册第 3.3 节的 8 个只读工具，其中以下两个支持离线调用：

| 工具 | arguments 示例 | 成功结果 `structuredContent.data` |
| --- | --- | --- |
| `mcman_item_search` | `{"query":"下界合金剑","limit":10,"offset":0}` | `items`（含 `id`、`name`、`name_zh`、`name_en`）、`total`、`limit`、`offset` 及图鉴信息 |
| `mcman_item_preview` | `{"draft":{"itemId":"minecraft:netherite_sword","player":"Alex"}}` | 第 4.3 节的预览对象，`canDeliver:false`，不签发发放凭据 |

不指定实例时两者都使用 `catalogSource:"builtin"`、`version:"26.3"`、`serverId:null`。指定 `--server` 或工具参数 `serverId` 后使用对应的 `native` 或 `mcsm` 图鉴，不回退到内置图鉴。CLI `--json` 与 MCP 的 `structuredContent` 共用同一结果对象，非法输入为 `INVALID_INPUT`（CLI 退出码 2，MCP `isError:true`）。

### 面板接入示例（M1.3）

从根目录构建后可直接运行，无需全局安装。以下为示例，地址、profile 和 ID 需替换为自己的测试环境；登录仅支持交互终端，密码隐藏输入。省略 `--profile` 仅使用 `default`。

```sh
node cli/dist/index.js login --url https://mc.example.com --profile home
node cli/dist/index.js profile list --json
node cli/dist/index.js whoami --profile home --json
node cli/dist/index.js health --profile home --json
node cli/dist/index.js server list --profile home --limit 10 --offset 0 --json
node cli/dist/index.js server status native:survival --profile home --json
node cli/dist/index.js player list mcsm:12 --profile home --json
node cli/dist/index.js capabilities native:survival --profile home --json
node cli/dist/index.js item search 下界合金剑 --server mcsm:12 --profile home --json
node cli/dist/index.js item preview --file sword.json --server native:survival --profile home --json
# 使用完毕后清除本机会话，保留非敏感配置
node cli/dist/index.js logout --profile home --json
```

- 配置文件 `~/.mcman/profiles/profile-<name>.json` 仅含 profile、origin、username。会话和过期时间由可选运行依赖 `@napi-rs/keyring` 存入系统凭据库（Linux 要求 Secret Service）；未安装、不可用或锁定时返回 `STORAGE_UNAVAILABLE`（退出码 6），不改存明文。不依赖凭据库的离线调用仍可用。只接受 HTTPS 根地址，开发时允许 `localhost`、`127.0.0.1`、`[::1]` 的 HTTP。
- MCP 启动时固定 profile、origin 及用户；首次建立或更改绑定后重启，同一绑定的会话按调用重新读取。`logout` 的 `localCleared` 和 `panelLogout` 分别表示本地清理及本次面板注销请求的结果，不代表全设备撤销。
- `server list` 和 `player list` 支持 `limit`（默认及最大 50）与 `offset`。`server list` 在顶层返回分页信息，玩家和物品结果在 `data` 中返回。`RUNTIME_DISABLED` 表示明确未启用；原生列表 404 只提示接口缺失，不断言原因。`capabilities` 结合身份与列表或指定实例状态、图鉴判定；未探测的玩家查询能力为 `unknown`。
- 查询只使用面板 GET；后端可能为玩家名单执行只读 `list` 查询，或为图鉴准备版本数据。准备中每次调用只请求一次，返回 `CATALOG_PENDING` 后由调用方间隔 4 秒重查，最多 3 次。普通登录下所有预览 `canDeliver:false`。

按 [Agent 安装协议](../frontend/public/install.md) 安装后，确认 `mcman --version` 可用。用户先在自己的终端登录，MCP 配置不写密码或令牌。Codex 的 TOML 示例：

```toml
[mcp_servers.mc-manager]
command = "mcman"
args = ["mcp", "--profile", "home"]
```

支持 `mcpServers` 的宿主使用等价配置：

```json
{"mcpServers":{"mc-manager":{"command":"mcman","args":["mcp","--profile","home"]}}}
```

若宿主找不到 npm 启动器，可用 `node` 作为 command，把安装产物 `dist/index.js` 的绝对路径放在 args 首位。分别验证 Windows 与 Linux 下含空格、中文路径。MCP 在无会话时仍能列出工具并完成离线生成，在线查询提示用户在终端登录；不能从协议 stdin 读取密码。

### M2 使用边界与操作（默认关闭）

以下是操作说明，不是自动化测试步骤。仅在已获授权的隔离测试环境使用；预览不会提交，确认后将向目标实例发送真实命令。

1. 管理员本人在终端执行 `mcman login --url https://mc.example.com --profile home --enable-item-give`，替换为自己的面板地址。开关仅限本次登录。普通 `login` 重新登录（不加开关）或 `logout` 即关闭；每次成功登录都会使旧标识失效。`capabilities native:survival --profile home` 的 `itemGiveEnabled` 表示本次登录开关，`canDeliver` 是实例层预检，仍以本次草稿预览为准。
2. CLI：`mcman item preview --file sword.json --server native:survival --profile home --json`。检查 `canDeliver`、`blockReasons` 和 `warnings`。仅在用户明确要求发放时，由本人使用 `mcman item give --preview <previewId> --profile home`，核对终端展示后输入 `GIVE`。stdin 和 stderr 都须为交互终端，`--json` 不跳过确认；不提供 `--yes`、草稿或命令文本参数。
3. MCP：同一绑定启用后刷新工具列表，必要时重启宿主。仅信任确实会展示人工表单的宿主；声明 `elicitation.form` 且当前登录已启用才可列出及调用第 9 个工具 `mcman_item_give`。先在同一 MCP 会话执行带 `serverId` 的 `mcman_item_preview`，再仅传 `{"previewId":"本次返回值"}`；必须由本人接受表单并明确勾选确认。协议无法保证不可信宿主背后有真人。没有表单时请本人在 CLI 重新预览或使用面板。
4. [短期预览](../cli/src/sdk/previews.ts)有效期 5 分钟。CLI 使用 `~/.mcman/previews/`，内容由系统凭据库内的本次登录随机密钥加密认证，下一次签发清理过期文件。MCP 仅保留本进程最近 128 条未使用预览。两种模式不可互用；标识不是授权。开始确认时即原子占用，确认及复查限时 60 秒且不能超过预览期限。取消、超时、复查失败均不可复用；修改草稿须重新预览，原标识始终只指向原草稿，不会重新读取文件。
5. [SDK](../cli/src/sdk/items.ts) 复查并重建命令后仅提交一次。退出码 7 表示未提交；8 或调用中断丢失回执时可能已提交，禁止自动重发，先人工核对。成功只确认命令已发送。单次保护只针对同一个预览，不能防止不同预览或其他客户端重复发放。

### Skill 的安装与使用（M1.4）

产品指南见 [SKILL.md](../cli/skills/mc-manager/SKILL.md)，详细示例见[命令与错误处理](../cli/skills/mc-manager/references/commands.md)和[草稿与物品预览](../cli/skills/mc-manager/references/items.md)。安装不依赖面板会话，不安装其他 Skill，也不写入 MCP 配置。

从仓库根目录运行（已安装本地包时可将 `node cli/dist/index.js` 换为 `mcman`）：

```sh
npm --prefix cli ci
npm --prefix cli run build
node cli/dist/index.js skill status --json
node cli/dist/index.js skill install --target codex
node cli/dist/index.js skill status --target codex --json
```

- 目标固定为用户目录 `~/.agents/skills/mc-manager/`。`status` 只读，报告 `path`、包版本 `packageVersion`、安装版本 `installedVersion`（无有效记录时为 `null`）及差异路径 `differences`。`missing` 表示未安装，`current` 表示一致，`different` 表示有差异。状态查询成功时即使有差异也退出 0，自动化请检查 `data.status`。
- 首次 `install` 返回 `installed`，写入三份文档及 `.mcman-version`；再次安装一致版本返回 `current`，不改文件。旧版本、增删文件或用户改动均停止安装（退出 2）。先备份并人工核对，再将原目录移出 Skill 搜索路径后重新安装。安装路径上的链接或非目录不会被当作普通目录写入。
- 仓库内调试可手动复制 `cli/skills/mc-manager/` 到空的 `.agents/skills/mc-manager/`，避免与用户级副本重复。`skill status` 仅检查用户级安装。安装后重新打开 Codex 会话，确认可选择 `$mc-manager`。

**CLI + Skill**：确保宿主终端能运行 `mcman --version`，不需要配置 MCP。可以从 `cli/` 执行 `npm link` 将本地构建的命令加入全局 npm 路径（可选，会改变本机全局链接，不是发布）。仅离线生成无需登录；在线查询由用户在终端按上节登录，再指定 profile。

**MCP + Skill**：宿主只需提供上节的 MCP 工具，不需要授予 Agent 终端权限。若直接用本地构建，可手动配置以下 Codex 示例，路径替换为实际绝对路径；不要与上节同名配置重复。登录由用户在终端单独完成，勿把凭据写入配置。

```toml
[mcp_servers.mc-manager]
command = "node"
args = ["C:/项目目录/mc-manager/cli/dist/index.js", "mcp", "--profile", "home"]
```

两种环境可分别尝试：

- `$mc-manager 列出 home 面板所有服务器，生存服现在有谁在线？` 先核对身份，发现同名则询问。仅在获准的面板执行查询。
- `$mc-manager 给 Alex 设计一把彩虹名称、锋利 255 的下界合金剑，只给我命令。` 不指定实例，走内置 26.3，不访问面板。即使启用 M2 也不发放。

## 6. 实施顺序与验收

每一步都应能单独评审。勾选表示已完成本地验收，不代表已发布。

- [x] **M1.1 共享生成核心**：提取纯函数，补齐固定草稿样例；React 现有测试、构建和前端镜像构建通过。
- [x] **M1.2 离线打通**：完成 npm 入口、`item search/preview`、对应 MCP 工具及内置图鉴打包。断网、未登录、无仓库环境也可生成，CLI 与 MCP 对同一草稿逐字节一致。
- [x] **M1.3 接入面板**：落地 profile、安全会话、查询接口、双来源聚合和实例图鉴；用模拟 HTTP 验证路径、方法和错误映射，再用测试面板 `viewer` 验证。查询与预览不得发出游戏写请求。
- [x] **M1.4 交付 Skill**：补齐安装与状态命令、参考文档和配置示例。分别在仅 CLI + Skill、仅 MCP + Skill 环境验收第 1 节的前两个需求。M1 的 `tools/list` 中不得出现写工具。
- [x] **M2 受控发放（本地模拟验收）**：完成第 4.4 节及失败用例，默认关闭。CLI 与 MCP 均只向回环模拟面板测试提交；另用隔离 Fastify 验证 SDK 至模拟 Runtime 的发放链路。
- [ ] **M2 实际发放验收（待确认测试目标）**：须另有明确授权、隔离测试实例和人工确认。
- [ ] **后续独立迭代**：按能力补充日志、白名单、世界规则、备份、生命周期；每个写操作单独评估影响与权限。公开发布前核对包名、图鉴分发许可、依赖、版本兼容表和安装说明。

### M1.1 / M1.2 验收记录（2026-12-23）

- [共享核心](../shared/item-core/) 复用原 React 的草稿默认值、版本判断、命令序列化、字节计数、附魔规则和图鉴匹配。React 保留原导入路径与交互。迁移前固定的[对照草稿和命令](../shared/item-core/sword.fixture.json)含中文彩虹名、引号、反斜杠、CRLF、锋利 255、不可破坏与隐藏提示；三端逐字节一致（322 字节）。最小样例为 37 字节。
- React 全量 7 个文件、65 项测试及生产构建通过；从仓库根目录构建 `frontend/Dockerfile` 通过。`.dockerignore` 已允许共享目录，TypeScript 会跟随模块导入，无需扩大项目根目录。
- [CLI 与 MCP](../cli/src/) 共用[离线 SDK](../cli/src/sdk/items.ts)。[自动化验收](../cli/tests/offline.test.mjs)在 Windows Node 24、Linux Node 22 Alpine（`--network none`，未挂载源码及原始图鉴）各通过 5 组测试。实际打包、仓库外离线安装、中文及空格路径、CLI 文件与管道、分页、错误、互斥提示、512/513 字节、真实 stdio 握手及两个工具调用均已验证。
- 包为 `private:true`，`npm pack ./cli --dry-run` 仅列出 `package.json` 和 `dist/index.js`（包含运行依赖、共享核心和图鉴）。未发布、未连接面板或发送游戏命令。已添加 [CI](../.github/workflows/verify.yml) 的 `cli` 作业。实例相关的回归项从 M1.3 起验收。

### M1.3 验收记录（2026-12-23）

- [共享 SDK](../cli/src/sdk/) 提供 profile、身份验证、只读查询、双来源聚合和实例图鉴。CLI 与 MCP 使用同一组 schema 和处理函数；MCP 不注册登录、注销、任意路径、控制台或发放工具。未修改 React 或面板后端接口。
- Windows Node 24：`npm --prefix cli test` 共 9 组通过（5 组离线 + [4 组面板测试](../cli/tests/panel.test.mjs)）。本地 HTTP 校验方法和路径、身份隔离、过期与注销、401/403、重定向、超时、部分成功、历史状态和版本边界。真实 CLI 与 stdio MCP 子进程通过测试凭据库对比 8 个工具。另用临时测试值验证了 Windows 系统凭据库读写及清理。
- [隔离 viewer 验收](../cli/tests/viewer.test.mjs) 1 组通过：回环地址启动仓库 Fastify，使用临时 viewer、内存用户与实例数据、模拟 Runtime，经过真实登录、会话校验、查询、停服实例 26.3 图鉴搜索、预览及注销。除登录和注销外面板请求均为 GET，Runtime 写请求为 0。没有连接外部部署、生产数据库或真实游戏服务器。
- Linux Node 22 Alpine `--network none` 离线打包安装及 stdio 回归 5/5 通过。`npm pack ./cli --dry-run` 仍仅含 `package.json`、`dist/index.js`；平台凭据库依赖由 npm 可选安装。未发布。以上为 M1.3 当时的打包范围。

### M1.4 验收记录（2026-12-23）

- [Skill 命令](../cli/src/commands/skill.ts)仅注册在 CLI。Windows Node 24 下 `npm --prefix cli test` 通过 13/13 组；[离线打包测试](../cli/tests/offline.test.mjs)在临时用户目录检查首次和重复安装、状态与版本、改动/缺失/多余文件、目录链接、同名目录和相邻 Skill 保护。Skill 格式校验通过。`npm pack ./cli --dry-run` 仅含 `package.json`、`dist/index.js` 和三份 Skill 文档，包仍为私有，未发布。
- [示例合同测试](../cli/tests/panel.test.mjs)从临时安装后的参考文档读取两列示例，分别只用 CLI 子进程或只用真实 MCP stdio 调用。模拟面板 viewer 查询每组 5 次 GET，返回两类实例，定位到已就绪的 `native:12` 生存服，刷新名单得到 Alex。彩虹「星河」锋利 255 下界合金剑搜索和预览均不访问面板，核对 UTF-8 长度和 `canDeliver:false`。`tools/list` 仍只有 8 个只读工具，不包含安装或发放。以上验证的是文档示例与接口，不是宿主模型自动触发测试。
- `npm --prefix cli run test:viewer` 隔离 Fastify 测试 1/1 通过，未对真实服务器执行写操作。Docker 未运行，本阶段未复跑 Linux 容器测试。

### M2 验收记录（2026-12-23）

- Windows Node 24.14.1，私有包 `0.2.0`。`npm --prefix cli test` 通过 19/19（含 [6 组 M2 测试](../cli/tests/panel.test.mjs)）。`npm --prefix cli run test:viewer` 隔离 Fastify 测试 1/1 通过。Skill 格式校验及 `npm pack ./cli --dry-run` 通过，仍仅含入口、包元数据与三份 Skill 文档，未发布。
- 在临时用户目录和模拟凭据库中启动构建后的 CLI（测试子进程模拟 TTY）及真实 stdio MCP（官方客户端模拟表单应答）。默认或无表单时仅 8 个只读工具，并拒绝直接调用隐藏工具。启用且有表单时列出第 9 个工具。验证了 CLI 加密存储、标识替换、跨模式隔离、并发占用和重放保护。
- 回环模拟面板验证：离线、远程、viewer、未就绪、版本不符、超出 512 UTF-8 字节、拒绝确认、过期、身份或目标变更均未提交。CLI 和 MCP 各自并发使用同一预览时各仅 1 次 POST，核对路径、Cookie 和命令正文。断线、5xx、超时、缺失或负面回执均为 `DELIVERY_UNKNOWN`，无自动重发。
- 未连接真实部署或游戏服务器，未验证实际玩家收取、第三方宿主人工确认界面或服务端跨客户端幂等。M2 本次未复跑 Linux 容器测试。

### M2 隔离联调与回归（2026-12-24）

- Windows / Node 24.14.1：`npm --prefix cli test` 19/19，`npm --prefix cli run test:viewer` [隔离 Fastify 测试](../cli/tests/viewer.test.mjs) 2/2，`npm --prefix frontend-react test` 65/65。React 生产构建与 `npm pack ./cli --dry-run` 通过，包内仅 5 个预期文件。
- 测试使用回环地址、临时用户、内存凭据库和模拟 Runtime。viewer 无游戏写入；管理员显式启用后，预览和取消均不提交，模拟确认后通过真实 Fastify 管理员路由仅转发一次 `give Alex minecraft:stone 1`，取消和已提交的标识均不可重用。未连接外部部署，未验证玩家收取。
- 部署判断：M2 客户端复用基线已存在的 [原生命令路由](../backend-ts/src/native-routes.ts) 和 [Runtime 适配器](../backend-ts/src/native-runtime.ts)。先核对已部署版本、原生控制台能力和面板 HTTPS 地址；兼容时可直接使用本地构建的客户端，无需为发放测试重启服务。预览通过不等于写接口可用。
- 实测前确认隔离原生实例 ID、在线测试玩家、物品与数量及一次发放授权。由管理员本人按上文操作，在 CLI 或 MCP 中选择一种方式确认一次，核对实例日志和玩家背包后再记录结果，最后退出测试登录。结果未知时停止，不重发。验收记录勿包含凭据、会话或预览标识。

### npm 正式发布与验收（2026-12-25）

- `mc-manager-cli@0.2.0` 已公开发布，发布时 `latest` 指向 `0.2.0`。包内共 7 个文件：入口、包元数据、README、第三方许可和三份 Skill 文档。此前各阶段的私有包记录仅为历史快照。
- 经 npm 官方仓库核对 `dist.integrity` 与本地发布包一致。在 Windows / Node 24 下用空缓存和独立前缀安装，`mcman --version` 输出 `0.2.0`，临时用户的 Skill 状态为 `missing → installed → current`。真实 stdio MCP 列出 8 个只读工具，下界合金剑搜索结果与 CLI 一致，物品预览通过，未执行发放。

### 最小回归矩阵

| 范围 | 必测输入 / 场景 | 通过标准 |
| --- | --- | --- |
| 生成一致性 | 彩虹中文名、引号与反斜杠、多行描述、锋利 255、不可破坏、隐藏提示 | Web、CLI、MCP 对同一草稿的命令与 UTF-8 长度一致 |
| 输入边界 | `air`、未知物品、玩家选择器、数量 0/65、重复附魔、等级 256、控制字符、合法但互斥的附魔 | 非法输入拒绝；互斥提示保留且不改写合法草稿 |
| 版本和字节 | 1.21.4、1.21.5、26.3、未知版本、图鉴准备中、512/513 字节 | 旧版和未知拒绝；等待有界；512 可进入后续检查，513 仅预览 |
| 实例隔离 | `native:12` 与 `mcsm:12`、同名、一个来源失败、状态刷新失败 | 不串实例，不丢可用数据，不把旧值当实时值 |
| 登录和会话 | 同用户两面板、过期、注销、viewer、凭据库不可用 | 不串凭据、无明文泄露；失效后 MCP 不继续使用旧会话 |
| 交互与协议 | 以子进程启动真实 stdio，调用初始化、列举及查询工具；注入无效参数 | stdout 无非协议输出；业务错误与 CLI 错误码一致；无隐藏交互阻塞 |
| 发放保护 | 只预览、远程、viewer、取消、无确认能力、版本变动、未就绪、预览重用 | 模拟服务收到 **0 次** 不符合条件的发放请求 |
| 发放回执 | 正常确认、并发调用、提交后超时 | 同一预览最多 1 次 POST；只报告提交状态，超时不重发 |

当前回归命令（从仓库根目录运行）：

```sh
npm --prefix frontend-react ci
npm --prefix frontend-react test
npm --prefix frontend-react run build
docker build -f frontend/Dockerfile -t mc-manager-frontend:item-core-test .
npm --prefix cli ci
npm --prefix cli test
npm --prefix backend-ts ci
npm --prefix cli run test:viewer
npm --prefix cli run build
npm pack ./cli --dry-run
```

`npm --prefix cli test` 会先构建，再自动打包并在临时目录安装和运行，不需要全局安装。测试断言打包白名单和临时用户目录下的 Skill 安装与状态；包内不得携带 `.env`、个人配置、测试凭据或日志。
