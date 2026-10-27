# Minecraft 版本数据

每个精确版本使用独立目录，禁止隐式回退到其他版本。没有经过来源核对的 26.3 数据随仓库发布。

导入流程和格式见仓库 `docs/阶段4-玩家与管理工具.md`。在 `backend` 目录运行 `python -m app.import_version_data --help` 查看参数。

目录包含 `manifest.json`、`items.json`、`blocks.json`、`effects.json`、`structures.json`、`biomes.json` 和 `pois.json`。测试数据只在测试临时目录内生成，不供真实管理操作使用。
