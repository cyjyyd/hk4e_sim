# 运维手册

## 管理 CLI

```bash
node src/admin.js create <username> <password>
node src/admin.js set-password <username> <password>
node src/admin.js delete <username>
node src/admin.js list

node src/admin.js approve-admin <配对码> [--role admin|superadmin|auditor]
node src/admin.js admins
node src/admin.js admin-set-role <username> <role>
node src/admin.js admin-reset-password <username> <newpassword>
node src/admin.js admin-delete <username>

node src/admin.js password-reset-link <email>
node src/admin.js invite-generate <count> [--ttl 30] [--max-uses 1] [--note ...]
node src/admin.js invite-list
node src/admin.js invite-revoke <code>
```

管理后台的“邀请码”页也可直接生成/作废邀请码。普通管理员每天默认可生成 10 次
（`config.admin.inviteDailyLimit`），超级管理员不限制；auditor 角色只读。

## 维护模式

管理后台 `POST /admins/maintenance` 或环境变量 `SDK_MAINTENANCE_ENABLED`。
可分别控制游戏登录、注册、账号中心的拦截；维护状态持久化到 store。

## 封禁与反作弊

- 手动封禁：管理 API `POST /admins/accounts/:uid/ban`；
- 自动封禁：`antiCheatWatcher` 增量读取 gameserver 日志，识别速度/伤害/包频率/关键字；
- 封禁同步：SDK 同时写入 `db_hk4e_config_gio.t_login_black_uid_config`。

## 备份与恢复

手动备份：

```bash
node tools/backup.js manual-smoke 30
```

备份目录 `backups/auto/`。`store.type=mysql` 时会按表导出 `sdk_*` JSON。
恢复时把对应 SQLite `accounts.db`/Mongo 集合/MySQL 表数据导入，
并核对 `t_player_uid.json` 与游戏库映射一致。

## 从 MongoDB 迁移到 MySQL

```bash
node tools/migrate_mongo_to_mysql.js --drop --verify
node tools/migrate_mongo_to_mysql.js --verify-only
```

`--drop` 会清空 `hk4e_sim` 的 `sdk_*` 表后重新迁移，`--verify` 会逐集合比对
Mongo 与 MySQL 的数据（账号、管理员、会话、审计、设置、邀请码、邮箱验证、登录码）。
`--verify-only` 只做比对，不修改数据。
迁移完成后把 `config.json` 的 `store.type` 改为 `mysql` 并重启服务。

## 日志

- `SDK_LOG_LEVEL=info`：只输出启动、登录/注册/combo、邮件、封禁等关键事件；
- `SDK_LOG_LEVEL=debug`：额外输出设备绑定、区服请求、Turnstile 校验、在线人数刷新；
- 日志直接写到 stdout/journald，不写本地文件。

## 常见问题

- 服务无法启动：确认 `config.json` 合法、`keys/` 完整、Mongo/Redis 可达；
- 测试大量 skip：`keys/` 缺失，按 `keys/README.md` 补齐；
- 注册页 502/404：确认绑定地址与反向代理回源一致（默认 `::1:2888`）；
- 邮箱收不到验证码：检查 `email.transport`、发件人域名 SPF/DKIM、以及免费域名被反垃圾拦截的情况。
