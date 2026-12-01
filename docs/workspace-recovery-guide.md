# cookie 安全恢复与独立设备备份向导

先说人话：**D 盘有备份，不代表坏掉这块硬盘后还能找回资料。** C 和 D 可能只是同一块硬盘分成两个区域。真正的独立副本要放到另一块物理设备，并实际验证恢复。

## 1. 只读查看磁盘，不自动选择

在 `D:\event\vsummary` 执行：

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B -X utf8 'D:\event\vsummary\tools\workspace_recovery.py' inventory
```

清单里的 `system_only` 表示不能用于新依赖或备份，`selected` 总是 false。工具不自动选择 E／F，不挂载磁盘，不创建目录。设备身份只输出哈希，不输出磁盘序列号。

不同盘符若映射到同一个物理设备，`independent=false`。映射不完整、虚拟磁盘或未知阵列为 `null`，不能把“不知道”包装成“安全”。检查只证明**当前这台机器上**明确指定的源与目标设备关系，不证明旧归档原设备身份，也不代表换机恢复成功。

## 2. 先规划恢复，不执行

必须明确五个东西：完整归档、对应源码快照、对应 MySQL、归档里的应用版本、全新恢复目录。不要把旧归档的 manifest 改成当前源码哈希。

```powershell
& 'D:\event\vsummary\runtime\python.exe' -B -X utf8 'D:\event\vsummary\tools\workspace_recovery.py' plan `
  --purpose rehearse `
  --backup 'D:\backups\vsummary\你已核验的归档' `
  --app-root 'D:\backups\vsummary\对应源码快照' `
  --mysql-home 'D:\event\vsummary\runtime\mysql' `
  --app-version '归档receipt中的app_version' `
  --destination 'D:\restore-tests\vsummary\全新演练目录'
```

这些中文路径只是填写位置示例，不能原样运行。计划返回完整性、源版本匹配、容量、Windows 用户作用域、阻塞原因与步骤。

- `ready_no_execution`：前提检查通过，**还没有复制／启动数据库／迁移／解密**。
- `blocked_no_execution`：不要反复强行运行；先解决对应的版本、目录、容量或账号问题。
- `isolated_upgrade_required=true`：备份 schema 早于匹配源码的迁移 head，应先在新目录恢复，再隔离迁移和比较原始 SQL／Blob；不能直接覆盖正式库。

真正恢复和演练仍使用 `workspace_backup.py restore`／`rehearse`，参数必须与通过的计划一致。完整字节副本是 cold backup（冷备）：先停止已核对的应用，捕获最终 SELECT-only receipt，再正常关闭 MySQL 后归档。恢复计划不会替你停正式服务。

隔离实例启动前重新检查数据库、日志、锁／PID、临时与导出目录，拒绝链接重定向，也拒绝共享硬链接的可写文件。硬链接是“两个路径对应同一份文件字节”；仅看目录位于 D 盘且与原库名字不同，不能保证副本独立。检查不替代受信任目录权限，也不证明扫描后没有其他程序并发改动文件。

## 3. 明确选择独立设备，再复制已验证归档

备份工具现在接受用户明确指定的非系统本地盘，不再硬编码只能 D；仍拒绝 C、系统盘、UNC、磁盘根目录、`..`、symlink／junction、覆盖现有目录和目标越界。目标磁盘必须已连接，不自动替你选盘或挂载。

先用 `plan --purpose independent-copy --backup ... --source-data-root 'D:\event\vsummary\.vsummary' --destination '用户选定的非系统盘:\cookie-backups\新目录'` 检查。源目录是用户明确指出的**当前**资料目录，不能从旧归档猜当前设备。

确认后才调用 `copy-verified-backup`，加上 `--confirm-independent-device`。工具在目标同父 `.partial` 目录分批复制，逐文件验证，保留原清单和加密内容，成功后原子发布；失败留下不被当成成功的诊断目录，不自动删除旧资料。它不重写归档、不解密密钥、不启动数据库。

本轮没有用户指定的独立新设备，**没有执行外置盘复制，也没有进行异机恢复**。

## 4. 换用户／换机的凭据边界

DPAPI 是 Windows 的“只给这个用户解锁”的加密机制。备份中的模型配置与受管 MySQL 密码仍是加密的，不会导出明文。复制加密归档可以保留资料，但它不会变成可直接由另一个用户启动的应用。

- 同用户恢复：仍须隔离演练验证可解密；SID 相同不是对解密成功的保证。
- 换用户或换机：计划明确阻止自动恢复启动，提示重新绑定，而不是破解或跳过保护。
- 若原用户仍可访问，先做经过专门审核的迁移／重绑定流程，再验证新账号；不要把 `.env` 或数据库密码发到聊天里。
- 若原用户与凭据均已丢失，本版本没有安全的一键跨用户重绑定功能。原始加密归档仍保留，不能宣称这一问题已经自动解决。

## 5. 学习包不是完整备份

`D:\event\vsummary\data\exports\study-packs` 是可从 SQL 摘录重新生成的 Markdown／JSON 学习包。完整 SQL、来源快照和 Blob 在 `D:\event\vsummary\.vsummary`；当前 canonical 冷备不自动打包项目根 `data\exports`。如要保留某次导出版本，请明确把该导出目录另行复制到用户选择的独立位置。

## 简短教学

- **是什么**：恢复前检查（recovery preflight）验证前提，恢复演练（restore rehearsal）才证明资料能被重新打开。
- **为什么**：完整文件可能仍遇到源码版本不匹配、同硬盘故障或用户加密绑定问题。
- **通常怎么做**：保留不可篡改的归档 → 检查位置和版本 → 在全新目录恢复 → 比较全部资料 → 再决定正式切换。
- **下次怎么描述**：“请做只读恢复预检查，核对物理设备、清单哈希、匹配源码、schema 与 DPAPI 作用域，不要直接覆盖生产库。”
