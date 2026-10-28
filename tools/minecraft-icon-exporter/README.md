# 26.3 客户端静态物品图标导出器

使用 **Minecraft Java 26.3 原版物品栏渲染器**绘制物品，由游戏截图接口读取已绘制的画面，再按物品裁出 64×64 PNG。可以处理方块、楼梯、箱子、旗帜、药水、多层皮革装备及该客户端支持的特殊物品模型。

模组仅安装在客户端，不安装到 Minecraft 服务器，也不需要修改 MCSManager。导出操作不会发送服务器命令、改变背包或编辑世界。建议在单人临时世界运行。

本次已基于本机实际的 26.3 客户端、Fabric Loader 0.19.5、Fabric API 0.161.0+26.3 和 Java 25 **编译通过**。尚未启动游戏完成 GPU 截图验收，因此先运行 sample 检查画面，成功后再全量导出。不能将编译成功当作已验证全部图标。

## 1. 安装已构建的辅助模组

成品文件：

```text
D:\1anguage\MyProject\mc-manager\tools\minecraft-icon-exporter\dist\mc-manager-icon-exporter-0.1.0+26.3.jar
```

关闭游戏，将这个 JAR 复制到你的 PCL Fabric 实例 mods 目录：

```text
D:\1ayouxi\PCL\.minecraft\versions\26.3-Fabric 0.19.5\mods
```

该目录现有的 `fabric-api-0.161.0+26.3.jar` 必须保留。不要使用纯原版 26.3 配置启动，也不要把本模组放到服务端。导出结束后可以移除本辅助模组。

结构和生物群系由独立的服务端运行时模组导出，不能用这个客户端图标模组替代。参见 [`tools/minecraft-registry-exporter/README.md`](../minecraft-registry-exporter/README.md)；其 JAR 也放在本目录的 `dist/` 下。

如果成品被清理，可在项目根目录使用本地现有资源重新编译，不下载 Gradle 或依赖：

```powershell
python tools/minecraft-icon-exporter/build.py --game-dir "D:\1ayouxi\PCL\.minecraft" --profile "26.3-Fabric 0.19.5" --java-home "C:\Users\18706\AppData\Roaming\.minecraft\runtime\java-runtime-epsilon"
```

`--java-home` 指向含 `bin/javac.exe` 的 Java 25 目录。脚本只创建工具目录下的构建产物，不自动写入你的 mods 目录。工具源码和构建脚本保留在仓库内，客户端 JAR 和 Fabric API 不随模组打包发布。

## 2. 在游戏中先导出样例

1. 用 PCL 启动 **26.3-Fabric 0.19.5**。
2. 暂时只启用原版资源，不使用改变模型/贴图的资源包或渲染模组。实际输出以当前客户端启用的资源为准。
3. 创建或进入单人测试世界，不需要作弊权限。
4. 建议窗口至少 1280×720，GUI 缩放设为 2；关闭 F3 调试信息。先等待资源加载完成。
5. 在聊天框输入本地命令：

```text
/mcicons sample
```

命令仅由客户端处理。导出期间会显示物品网格，保持窗口尺寸和 GUI 缩放不变，不要切换资源包，不要最小化游戏。按 Esc 可以取消；未完成的导出清单不会被导入器接受。

样例包含石头、橡木楼梯、玻璃、药水、喷溅药水、皮革胸甲、盾牌、白色旗帜、箱子、时钟和指南针。完成后在聊天中显示绝对输出路径。

默认输出在**实际游戏目录**下面；PCL 开启版本隔离时通常是：

```text
D:\1ayouxi\PCL\.minecraft\versions\26.3-Fabric 0.19.5\mc-manager-icons\26.3-<时间>-<随机后缀>\
  export-manifest.json
  icons\items\minecraft\stone.png
  icons\items\minecraft\oak_stairs.png
  icons\items\minecraft\potion.png
  ...
  preview\page-0001.png
```

若未隔离，可能位于 `.minecraft\mc-manager-icons`；以游戏提示的路径为准。查看预览图和样例 PNG，确认没有倒置、裁切偏移、空白、错误紫黑贴图或其他界面遮挡。

## 3. 全量导出

样例正常后输入：

```text
/mcicons export
```

模组遍历原版物品注册表，每次绘制一批物品，等待数帧后截图。每次运行创建独立目录，不覆盖上次导出。完成后 `export-manifest.json` 的 `status` 为 `complete`；失败/取消为 `failed`/`cancelled`。清单记录物品 ID、PNG 路径和 SHA256、实际默认堆叠上限、静态外观选择和无可见像素的物品。

输出约定：

- 每个基础物品 ID 一张静态 PNG，包含三维模型的物品栏视角。
- 背景为 `#161e2e`，与当前图鉴卡片一致，**不是透明图**。不用抠图，避免破坏玻璃等半透明物品。
- 药水、喷溅/滞留药水和药箭使用统一紫色代表外观，只用于展示，不代表具体药效。
- 皮革保持原版默认颜色；不为每一种染色组合生成图片。
- 时钟、指南针、水和岩浆等只截取当时一帧；附魔闪光关闭。
- 不绘制数量、耐久条和工具提示；不导出自定义 NBT/组件组合、每种药水效果或玩家地图内容。
- `air` 没有物品图标，会被跳过。模型渲染失败会停止并记录失败；其他没有可见像素的项目记录在 failures 中，保留原图或占位图。

## 4. 合并进面板版本资源

新增 `backend/app/import_rendered_icons.py`。默认**只补缺失图标**，保留已经导入的 681 个平面物品图标和 40 个 Buff 图标，沿用中文名称、所有注册表及独立导入的世界规则。堆叠上限从客户端导出的真实默认物品读取。

在 `backend` 执行，替换实际导出目录：

```powershell
python -m app.import_rendered_icons --version 26.3 --export "D:\1ayouxi\PCL\.minecraft\versions\26.3-Fabric 0.19.5\mc-manager-icons\26.3-实际目录" --output "D:\1anguage\MyProject\mc-manager\backend\data\rendered-26.3"
```

输出必须是不存在的新目录，禁止覆盖正在使用的资源。导入前校验精确版本、完整状态、物品注册表成员、重复 ID、PNG 尺寸和 SHA256、路径边界；全部校验通过后才写输出。失败或取消的导出不能导入。

如果以后希望统一所有物品的图标尺寸和背景，可以添加 `--replace-existing`；默认不替换已有平面图标。

确认新目录中的 `items.json` 和几个 PNG 后，停止后端，将原 `app/data/minecraft/26.3` 备份到该资源目录之外，再将新输出文件夹作为 `26.3` 放回。**JSON 和 icons 必须直接位于 26.3 下，不能再套一层 rendered-26.3**。重启后端，点击“刷新图鉴”；Docker 部署需要重建 backend 镜像。

也可以在完成游戏导出后，将生成目录放到项目 `backend/data/` 下，再让本聊天接入并核验。
