# 加密迁移归物数据与本地照片

可在项目根目录或新构建的应用容器内运行。使用 Node 22.18 以上版本。通过服务器的环境变量或密钥管理器设置独立的 GUIWU_ARCHIVE_PASSWORD，至少 12 位，另存于密码管理器。密码丢失无法解密。打包时指定与应用相同的 DATABASE_URL 和 LOCAL_UPLOAD_DIR，SQLite 请用绝对路径。脚本不会自动加载 .env。迁移时暂停写入。

1. 运行 node scripts/portable-backup.mjs pack household.gw 生成新文件。文件名存在时不会覆盖。
2. 运行 node scripts/portable-backup.mjs verify household.gw 验证密码、归档和本地图片摘要。
3. 在目标主机运行 node scripts/portable-backup.mjs unpack household.gw migration-new 解密到全新的目录。解密目录包含明文，请限制访问。
4. 将解包的 uploads 作为新实例的本地上传目录。创建新管理员后，在设置中选择「合并恢复备份」并加载 backup.json。核对各类记录数、跳过项、采购金额和本地图片。

迁移包沿用应用 JSON 的范围，不含登录账号、AI 对话、密钥及外部 OSS 图片文件。打包当前格式的本地物品和空间图片，缺文件会停止。大图库会占用较多内存。现有 JSON 恢复仍有请求和各类行数上限，请保留原服务器及独立的数据库和上传目录备份。定时执行可由 NAS 任务计划生成含日期的新文件并校验，单独安排保留策略。网页原有 JSON 自动备份仍为明文。

## 独立定时备份

在 NAS 任务计划、Windows 任务计划程序或 cron 每天低峰时运行一次。将工作目录设为项目根目录，在运行账户的密钥管理器中注入上文三个环境变量，BACKUP_DIR 与应用保持一致。请先将独立备份盘挂到 /mnt/vault，核实它已挂载且可写。应用容器使用时需将该盘映射进容器，设置同样的路径。避免与图片清理及迁移同时运行。

    15 3 * * * cd /srv/HomeInventory && mountpoint -q /mnt/vault && /usr/bin/node scripts/scheduled-backup.mjs /mnt/vault/household

Windows 可将程序设为 node.exe，参数为 scripts/scheduled-backup.mjs D:\HouseholdVault。首次手动执行并检查退出码、设置页的加密迁移包校验时间和独立盘上的 .gw 文件。失败会保留 .partial 文件供排查，成功时间不会前移。任务失败或连续两天无新包应由任务平台告警。脚本不自动删历史包，请在备份盘配置保留策略。校验只证明归档可解密且引用的本地图片摘要一致，仍需定期在空实例完成恢复演练。
