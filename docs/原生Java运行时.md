# 单 Linux 主机原生 Java 运行时

本切片基于 PR #1 和 Fastify 原生接入切片。原生链路使用 `/api/v1/runtime/instances` 与 `mcctl native ...`；这里的字符串 ID 与旧 `/servers` 的数字 ID 是两个独立命名空间。原生链路不需要创建 MCSManager 节点，不读写旧实例表。

## 实际依赖和实例准备

- 原生进程管理仅支持 Linux，最低 Go 1.25.2 构建（需要该补丁修复 Linux `os.Root.OpenRoot` 的子根路径名称）；非 Linux 仍可使用健康服务和 CLI，但配置原生数据目录后会明确拒绝启动。
- 运维明确提供绝对路径 `MC_RUNTIME_DATA` 和 `MC_RUNTIME_JAVA`，后者为实际 Java 可执行文件。不要使用 root 运行，也不要在两个运行时之间共享同一数据根目录；文件锁会拒绝第二个所有者。
- 实例须已存在于 `<MC_RUNTIME_DATA>/instances/<id>/`。ID 为 1–48 个小写字母、数字或短横线，首字符不能是短横线。登记只接受 ID、显示名称、JAR 文件名和 256–16384 MiB 内存上限，不接受工作目录、shell、Java 路径或额外 JVM 参数。
- JAR 是用户自行取得并信任的 Minecraft Java 服务端；用户须已同意对应 EULA，准备含 `eula=true` 的 `eula.txt`。运行时不下载 JAR、不替用户接受 EULA。Java 版本必须与该 JAR 匹配；可选镜像提供 Java 21，不代表支持需要其他 Java 版本的服务端或 26.3。
- 数据根目录及实例目录由专用运行用户独占管理。登记与 JAR 不允许是符号链接，归档拒绝链接和特殊文件，所有管理文件操作限制在 Go `os.Root` 下。Java/JAR/插件本身是受信任程序，文件根约束不构成恶意 JAR 的安全沙箱；不要在服务运行期间由其他工具重命名目录、修改归档或替换 JAR。

本机模式在现有环境外加：

```sh
# 先由运维准备目录、JAR、eula.txt 和 server.properties。
export MC_RUNTIME_DATA=/srv/mc-runtime
export MC_RUNTIME_JAVA=/usr/bin/java
# MC_RUNTIME_TOKEN 与 Fastify NATIVE_RUNTIME_TOKEN 必须一致。
mc-runtime
```

Fastify 默认 Compose 从 `RUNTIME_URL` 和 `MC_RUNTIME_TOKEN` 设置内部 `NATIVE_RUNTIME_URL` 与 `NATIVE_RUNTIME_TOKEN`。不配置运行时地址时，原生 API 路由保持关闭；配置后通过已登录的 Fastify 会话鉴权，并由 Fastify 在服务端使用 bearer token 调用 Go。`mcctl` 仍使用 `MC_MANAGER_URL`、`MC_MANAGER_USERNAME`、`MC_MANAGER_PASSWORD`。生产 CLI 走 HTTPS 登录，凭据与 Cookie 不写磁盘。React 原生实例管理页位于 `/react/native-runtime`，也可通过 API 或 `mcctl native` 管理。Java 25 的 Compose 配置和迁移回退步骤见 [Linux 服务器独立部署](./独立Compose部署.md)。

## 可选 Compose 部署

原有 `compose.yaml` 和健康镜像保持可用。新增原生覆盖文件，仅在明确选用时加入 Java、持久目录和 Fastify API 接入：

```sh
# 根 .env 设置：
# RUNTIME_URL=http://runtime:8090
# MC_RUNTIME_TOKEN=<至少 32 字符随机密钥>
# MC_RUNTIME_DATA_PATH=/srv/mc-runtime
# MC_GAME_BIND=0.0.0.0    # 需要对外开放游戏时显式设置；默认 127.0.0.1
# MC_GAME_PORT=25565
# 在宿主机预先创建 /srv/mc-runtime/instances/survival，文件归 UID/GID 65532。
docker compose -f compose.yaml -f compose.native.yaml --profile runtime up -d --build
```

该覆盖会让默认 Fastify 后端调用 Go 运行时。只在 Linux 部署；首次启动前须准备 Go 服务数据根、实例目录、JAR、Java、EULA 文件，并在 `.env` 设置强随机 `MC_RUNTIME_TOKEN`、`RUNTIME_URL=http://runtime:8090` 和绝对 `MC_RUNTIME_DATA_PATH`。基础 Compose 不设置 `RUNTIME_URL`，因此不启用原生 API。

`native` 镜像目标为 Temurin Java 21 JRE；默认镜像目标 `health` 不包含 Java。原生覆盖中 Java 位于 `/opt/java/openjdk/bin/java`，数据绑定到 `/data`，根文件系统只读，仅数据与临时目录可写。`init: true` 负责容器中的孤儿回收，停止宽限 45 秒。只映射一个游戏端口 25565；实例 `server.properties` 应监听该容器端口。其他实例需要运维配置不同游戏端口并增加相应映射；HTTP 运行时端口仍不对外发布。不要在活跃实例上执行 Compose 强制重建来实现游戏重启。

## 公开入口与 CLI

所有后端接口需现有登录会话。viewer 可列举、查看状态/日志/玩家/备份元数据；登记、启停、控制台、备份和恢复必须 admin 且 JSON `confirm=true`。例如首次登记：

```http
POST /api/v1/runtime/instances
{"id":"survival","name":"Survival","jar":"server.jar","memory_mb":1024,"confirm":true}
```

登记原子写入运行时自己的 `registry.json`，重启后仍存在；不会自动启动此前运行的实例。重复 ID 返回 409，不隐式覆盖已有配置。

```sh
mcctl native register survival server.jar 1024 --confirm
mcctl native list
mcctl native start survival --confirm
mcctl native status survival
mcctl native logs survival
mcctl native logs survival --follow
mcctl native players survival
mcctl native command survival "say hello" --confirm
mcctl native stop survival --confirm
mcctl native backup survival --confirm
mcctl native backups survival
mcctl native restore survival <32位备份ID> --confirm
```

CLI 延用 schema_version=1、ok/data/error JSON 与 0/1/2/3/4 退出码；`logs --follow` 按批次输出 NDJSON，Ctrl+C 正常退出。所有 native 写操作缺少 `--confirm` 时在发起网络请求前退出 2。原有 `health`、`players <数字ID>`、`kick <数字ID> ...` 行为保持兼容。

| 后端路径（相对 `/api/v1/runtime/instances`） | 方法 | 作用 |
| --- | --- | --- |
| 空路径 | GET / POST | 列举 / 持久登记 |
| `/{id}` | GET | 进程状态、PID、退出码、ready 和恢复门禁 |
| `/{id}/start`、`/{id}/stop` | POST | 显式确认的生命周期操作 |
| `/{id}/command` | POST | `{command, confirm}`，单条游戏命令 |
| `/{id}/logs?epoch=...&after=...` | GET | 带游标的增量输出 |
| `/{id}/players` | GET | 本次 list 查询的确认结果 |
| `/{id}/backups` | GET / POST | 备份元数据 / 停服快照 |
| `/{id}/restore` | POST | `{backup_id, confirm}`，停服恢复 |

## 状态、并发与异常

`running` 仅表示 Java 进程已创建；`ready=true` 来自受支持的启动完成日志，不能替代游戏协议连通性检查。`stopping` 等待 Java 退出，`stopped` 表示正常结束或尚未启动，非零退出或输出管道未按时关闭为 `failed`。Java 退出后的管道回收等待最多 2 秒，随后清理同一进程组的残留后代。控制台成功仅表示 stdin 提交成功，不代表游戏命令已执行。

每个实例对完整启停、控制台写入、玩家查询、备份与恢复串行加锁，冲突返回 409 INSTANCE_BUSY；重复启动拒绝，停止可重复查询/调用，不创建第二个进程。没有单独 restart 原语：先确认 stop 返回并检查状态，再 start。单行命令拒绝控制字符、前置 `/` 和直接 `stop`，生命周期应走专用入口。没有任何 `sh -c` 或可指定 shell 的执行路径。

停止先写 `stop` 并等最多 30 秒，随后对 Linux 进程组发送 TERM、再 KILL，最多额外等待 5 秒；只有确认 reaped 后才清除 PID。强制停止可留下非零退出码和未完成的游戏保存，必须检查日志。运行时正常退出会停服；父进程异常死亡由 Linux PDEATHSIG 清理直接 JVM，正常退出后也清理同一进程组的后代。插件自行逃离进程组/会话不在本片支持范围；生产应使用容器或 systemd 控制组进一步约束。

日志为运行时内存中最后 256 条、每条最多约 2 KiB 的 stdout/stderr 文本；终端控制字符被替换，不承诺跨进程的行顺序。Java 自己的 `logs/` 仍保留在持久目录。运行时重启更换 epoch，游标过旧或发生环形缓冲截断时 `truncated=true`，调用方不得把缺失日志当作完整历史。日志接口为增量快照，CLI follow 每秒取一次；当前没有 SSE/WebSocket。

玩家查询在同一实例操作锁内发送一次 `list`，只解析发送后符合受支持 Java/Paper 英文控制台格式的完整反馈，排除聊天前缀、人数不一致和重复姓名。5 秒未确认返回 504，不回退旧名单或虚构零人；非英文/插件自定义格式可能不支持。本片不合并旧 MCSManager 玩家列表与原生实例。

## 停服备份与恢复

只在无活跃 Java 进程时操作，运行中返回 409 STOP_REQUIRED。快照包含整个实例目录（含 JAR、世界、配置），存于数据根的 `backups/<id>/`；每份随机 ID、有 SHA-256 摘要和元数据，写完成、同步后才公开。默认最多 10 GiB 内容和十万个文件项；没有增量备份、在线备份、自动保留策略或远端下载接口。必须由运维预留至少归档和恢复 staging 所需磁盘空间。

恢复只接受本实例已知的备份 ID，校验文件尺寸与摘要后提取到新的 staging 目录，限制解压总量并拒绝路径穿越、绝对路径、反斜线、重复路径、符号/硬链接和设备。全部校验及文件同步后才替换目标。替换使用持久恢复日志；未提交就中断时，下次启动回滚原目录。恢复异常期间 `recovery_required=true`，禁止新操作，先停止/重启运行时完成回滚并核对日志与目录，不要盲目重复写操作。提交后原目录才清理；突然掉电可能留下未公开 `.part`、`.restore-*` 或已提交 `.previous-*` 文件，核对当前 registry 和恢复日志后由运维清理，不能在运行中随意删除。

备份不是数据库迁移：现有 SQL 模型、Alembic、MCSManager 节点和旧前端入口均未改。迁移至原生实例需要运维停服复制原实例数据到受管理目录并重新登记，不会自动接管旧 PID 或 MCSManager 的进程。

## 验证范围

Linux CI 用 Java 21 编译的确定性 FixtureServer 覆盖实际 JVM 生命周期、stdin、日志、原生玩家反馈、停服备份/恢复、进程组清理、同目录互斥和崩溃回滚；Fastify 集成合同使用真实 Go daemon、PostgreSQL fixture 用户、TypeScript/Fastify 和 `mcctl`，验证登记跨 daemon 重启持久化及管理闭环。FixtureServer 只用于协议测试，不等于 Minecraft 实机验收。集成脚本要求 `NATIVE_TEST_ADMIN_URL` 与 `NATIVE_TEST_DATABASE_URL` 指向一次性 PostgreSQL 测试数据库；CI 为每次作业创建独立数据库服务。

`python runtime/tests/native_smoke.py --jar /path/to/server.jar` 可在已取得服务端且明确同意 EULA 后执行真实游戏测试，须显式设置 `MINECRAFT_EULA_ACCEPTED=true`。测试只绑定 Linux 本机随机游戏端口，使用临时世界，验证启动就绪、say、零在线玩家查询、保存停止、世界快照恢复及再次启动，不覆盖真实玩家加入、模组、跨主机、性能或全部 Minecraft 版本。实际运行结果和准确版本记录在 PR 验证报告中；MCP/ACP 未实现。

CI 的真实 Minecraft 步骤默认跳过，仅允许在 `workflow_dispatch` 单次运行中显式选择布尔输入 `minecraft_eula_accepted=true`，表示有权同意 [Minecraft EULA](https://www.minecraft.net/en-us/eula) 并仅用于本次临时 1.21.1 测试。push、pull_request 以及输入为 false 的手动运行均只使用确定性 fixture，不下载官方服务端，也不读取或修改仓库级同意变量。选择该输入后才会下载官方服务端、核对元数据尺寸与 SHA-1 并执行测试；下载脚本本身不接受 EULA，也不提交 JAR 到仓库。

目前没有用户授权接受该条款，官方 Minecraft 实机检查仍待一次性授权。已有 Linux JVM fixture 结果只证明进程与协议闭环，不能声称已验收真实 Minecraft 1.21.1 或 26.3。合成 fixture 的 EULA 门禁测试文件不用于任何 Minecraft JAR。
