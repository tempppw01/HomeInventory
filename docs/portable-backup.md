# 加密迁移归物数据与本地照片

可在项目根目录或新构建的应用容器内运行。使用 Node 22.18 以上版本。通过服务器的环境变量或密钥管理器设置独立的 GUIWU_ARCHIVE_PASSWORD，至少 12 位，另存于密码管理器。密码丢失无法解密。打包时指定与应用相同的 DATABASE_URL 和 LOCAL_UPLOAD_DIR，SQLite 请用绝对路径。脚本不会自动加载 .env。迁移时暂停写入。

1. 运行 node scripts/portable-backup.mjs pack household.gw 生成新文件。文件名存在时不会覆盖。
2. 运行 node scripts/portable-backup.mjs verify household.gw 验证密码、归档和本地图片摘要。
3. 在目标主机运行 node scripts/portable-backup.mjs unpack household.gw migration-new 解密到全新的目录。解密目录包含明文，请限制访问。
4. 将解包的 uploads 作为新实例的本地上传目录。创建新管理员后，在设置中选择「合并恢复备份」并加载 backup.json。核对各类记录数、跳过项、采购金额和本地图片。

迁移包沿用应用 JSON 的范围，不含登录账号、AI 对话、密钥及外部 OSS 图片文件。打包当前格式的本地物品和空间图片，缺文件会停止。大图库会占用较多内存。现有 JSON 恢复仍有请求和各类行数上限，请保留原服务器及独立的数据库和上传目录备份。定时执行可由 NAS 任务计划生成含日期的新文件并校验，单独安排保留策略。网页原有 JSON 自动备份仍为明文。
