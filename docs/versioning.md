# 版本与发布管理

## 版本号来源

`VERSION` 是唯一的应用版本来源，格式与自更新器一致：

```
vMAJOR.MINOR.PATCH[.HOTFIX][-alpha[.N]|-beta[.N]|-rc[.N]|-hotfix[.N]]
```

示例：`v0.6.0`、`v0.6.1`、`v1.0.0-rc.1`、`v1.2.3.1`。

版本沿以下链路传递，改动必须从 `VERSION` 开始：

1. `VERSION`：源码、安装包和备份回执读取的权威版本。
2. `updater/installed.json` 的 `app_version`：已安装 Pack 的当前版本。
3. 远端 `vsummary-manifest.json` 的 `app.version`、完整包和增量包：发布侧版本。

前端的 `src/frontend/package.json`、`packages/workspace-ui/package.json`
是 npm 包版本，和 Pack 版本相互独立，不要一起改。

仓库通过 `.gitattributes` 固定 LF；提交前确认 `git diff` 没有整文件换行差异。

## 检查

```powershell
runtime\python.exe tools\release_version.py check
```

检查 `VERSION` 与 `updater/installed.json` 的格式和一致性。源码检出可以没有
`updater/installed.json`。文件存在但没有 `app_version` 时，`check` 会给出提示，
下一次 `bump` 会补写；一旦 `app_version` 存在，就必须和 `VERSION` 完全一致。

## 升级版本号

```powershell
runtime\python.exe tools\release_version.py bump patch --dry-run
runtime\python.exe tools\release_version.py bump patch
```

可选 `major`、`minor`、`patch`、`hotfix`。`hotfix` 增加第四段
（`v1.2.3` -> `v1.2.3.1`），优先用于已发布补丁线；其余级别会清空
第四段和预发布后缀。工具只改 `VERSION` 和 `updater/installed.json`，
不会自动提交、打 tag、上传安装包或修改远端 manifest。

不要手工编辑这两个文件。若检查报不一致，先恢复一致再升级。

## 发布步骤

1. 跑通本次改动的测试。
2. 用工具升级版本号，确认 `check` 通过。
3. 提交版本号改动，提交信息使用 `chore(release): vX.Y.Z`。
4. 在同一个提交上创建 annotated tag：`git tag -a vX.Y.Z -m "Release vX.Y.Z"`。
5. 构建 CPU/GPU 完整包和增量包，更新远端 `vsummary-manifest.json`。
6. 推送提交和 tag，再发布 manifest。

第 3 至 6 步会影响远端，需由负责发布的人显式执行；本工具不代做。
