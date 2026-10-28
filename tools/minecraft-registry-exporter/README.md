# Minecraft 26.3 服务端运行时注册表导出模组

该 Fabric **服务端**模组在 26.3 服务启动并加载完世界数据包后，读取结构、生物群系 ID 和当前世界启用的世界规则定义。规则默认值读取 `GameRule.defaultValue()`，整数/浮点范围读取规则的 Brigadier 命令参数定义。导出过程不修改规则或世界，也不需要执行游戏命令。

编译产物位于：

```text
tools/minecraft-icon-exporter/dist/mc-manager-registry-exporter-0.2.0+26.3.jar
```

## 使用

1. 复制服务端目录作为临时测试目录。需要导出正式世界实际使用的数据包时，把该世界的 `level.dat` 和 `datapacks` 也复制过去。不要在正式服务端目录直接试运行。
2. 使用 Fabric Installer 为 Minecraft 26.3 安装服务端。使用 Java 25，并保留 Fabric API 0.161.0+26.3（或兼容 26.3 的 Fabric API）在服务端 `mods` 目录。
3. 从该测试服务端的 `mods` 目录移走旧版 `mc-manager-registry-exporter-0.1.0+26.3.jar`，放入新版 JAR。保留 Fabric API；同一导出模组不能同时安装两个版本。启动一次并等待世界加载完成。
4. 服务端日志会报告输出目录。文件保存在服务端工作目录下 `mc-manager-registry-export/26.3-<运行时间>-<随机标识>/`，包含 `structures.json`、`biomes.json`、`gamerules-source.json` 和 `manifest.json`。成功清单标记 `status: complete`，记录各类数量、启用的数据包和规则导出方式。结构/群系列表为项目版本目录可用的 JSON 数组，每项含 `id`、`since` 字段。
5. 确认两个文件都非空，再将列表数据合并到 `backend/app/data/minecraft/26.3/structures.json` 和 `biomes.json`。先备份目标 JSON；保留原来非空条目及其名称字段，不要替换整个版本目录。同步更新现有 `manifest.json` 中的结构、生物群系数量和数据来源记录。

模组只接受 Minecraft 26.3，遇到空注册表会拒绝写出，避免生成看似成功的空文件。每次运行创建独立的新目录，不覆盖旧导出。若正式世界加载自定义数据包，必须在测试副本中启用相同的数据包；否则导出仅代表 Vanilla 注册表。

## 导入世界规则

`gamerules-source.json` 包含 `version`、来源、导出时间和 `rules`。规则条目使用实际命名空间 ID、`bool`/`int`/`float` 类型、定义默认值以及数值范围，可供 `app.import_gamerules` 直接读取。默认值不是当前世界值；模组只枚举当前世界特性集合启用的规则，不把未启用的实验规则加入列表。遇到不支持的类型或非有限数值范围会报告失败，不用猜测值补齐。

将生成的源文件复制到本机，例如 `D:\Minecraft\generated\gamerules-source.json`，在面板的 `backend` 目录用项目 Python 3.12+ 环境导入：

```powershell
uv run python -m app.import_gamerules --version 26.3 --input "D:\Minecraft\generated\gamerules-source.json" --source "Minecraft Java 26.3 Fabric 服务端；mc-manager-registry-exporter 0.2.0 运行时规则定义导出"
```

导入器生成 `backend/app/data/minecraft/26.3/gamerules.json`，附带来源、源文件 SHA-256 和导入时间。然后刷新世界规则页面。已有 `gamerules.json` 时先备份并移走后再导入；不会覆盖物品、结构、生物群系或图标资源。已经导入并翻译好的结构、生物群系无需再次复制，也不要用导出清单覆盖面板现有 `manifest.json`。

本模组导出规则定义，不包含中文显示名与说明。导出后可按同版本官方语言资源补充 `name_zh`、`description`，这些字段不是规则成员资格的依据。

0.2.0 已通过 Java 25 编译、JAR 清单检查，以及本机真实 26.3 游戏共用类的规则导出验证：默认特性为 58 条，全部特性为 59 条；导出的默认值与范围均可被游戏规则解析器读取。内存当前值改为 `true` 的 `keep_inventory` 仍导出定义默认值 `false`。两份验证输出均通过现有 Python 导入器和后端目录加载验证，重复导入被拒绝且其他资源文件保留。尚未在专用 Fabric 服务端启动新版 JAR 验证生命周期回调；实际规则数量以该测试服务端输出为准。

## 本地构建

构建脚本复用现有 PCL Fabric profile、本地 Fabric API 和 Java 25 JDK，不下载 Gradle、依赖或游戏文件：

```powershell
python tools/minecraft-registry-exporter/build.py --game-dir "D:\1ayouxi\PCL\.minecraft" --profile "26.3-Fabric 0.19.5" --java-home "C:\Users\18706\AppData\Roaming\.minecraft\runtime\java-runtime-epsilon"
```
