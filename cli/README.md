# mc-manager-cli

MC Manager 的命令行、stdio MCP 服务和 Codex Skill。使用 Node.js 22–24。非 Minecraft 官方产品，未经 Mojang 或 Microsoft 批准，与其无关联。

## 安装与离线试用

```sh
npm install -g --include=optional mc-manager-cli@0.2.0 --registry=https://registry.npmjs.org/
mcman --version
mcman item search netherite_sword --json
```

将下列内容保存为 UTF-8 的 `draft.json`，执行 `mcman item preview --file draft.json --json`。预览只生成命令，不发放物品。

```json
{"itemId":"minecraft:netherite_sword","player":"Alex"}
```

| 场景 | 支持范围 |
| --- | --- |
| 离线搜索和预览 | 内置 Java 26.3，无需登录 |
| 指定实例 | 添加 `--server` 和实例完整 ID，使用面板提供的精确版本图鉴，失败不会回退到离线数据 |
| 自定义物品 | 需要受支持的 Java 1.21.5+ 数据组件语法；不支持的版本会拒绝预览 |

## 连接 MC Manager 面板

将示例地址换成面板 HTTPS 根地址，不附加 `/api/v1`。登录需要交互式终端、可用的系统凭据库和可选依赖 `@napi-rs/keyring`。不要把密码写入命令或 MCP 配置。

```sh
mcman login --url https://mc.example.com
mcman whoami --json
mcman health --json
mcman server list --json
```

默认使用 `default` 配置。多个面板请在登录和查询时保持相同的 `--profile`。用 `mcman logout` 注销。默认只读；仅在需要真实发放时由管理员主动使用 `login --enable-item-give`。发放仅支持原生实例，须先预览并人工确认。结果未知时不要重试，先检查服务器。

## 智能体接入

- CLI + Skill：执行 `mcman skill install --target codex`，再用 `mcman skill status` 核对。安装到 `~/.agents/skills/mc-manager/`，不会覆盖已有改动。重新加载宿主。
- MCP：让宿主以 stdio 启动 `mcman mcp`，无需开放端口。登录或更换面板后重启 MCP。宿主不支持表单确认时不开放发放工具。

```toml
[mcp_servers.mc-manager]
command = "mcman"
args = ["mcp"]
```

内置物品 ID 与名称来自 Minecraft Java 26.3 注册表及语言数据，不含游戏客户端、服务端或图标。打入程序的第三方依赖许可见 `dist/THIRD-PARTY-NOTICES.txt`。
