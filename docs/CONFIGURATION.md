# 配置参考

启动时读取 `config.json`（由 `SDK_CONFIG_PATH` 可覆盖；文件不存在时回退到
`config.example.json`）。敏感字段建议留空并通过环境变量注入，不要把真实值提交 git。

## 顶层字段

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `server.bindAddress` | `::1` | 监听地址，生产环境保持回环 |
| `server.bindPort` | `2888` | HTTP 端口 |
| `server.accessAddress` | `sdk.example.com` | 对外访问域名，用于生成重置链接等 |
| `log.level` | `info` | `error`/`warn`/`info`/`debug`；`debug` 输出设备绑定、区服请求等诊断日志 |
| `dispatch.regions` | `[]` | 区服列表，每项含 `Name/Title/type/DispatchUrl` |
| `account.autoCreate` | `false` | 禁止游戏登录自动建号 |
| `account.maxPlayer` | `-1` | 最大在线人数，`-1` 表示不限 |
| `store.type` | `mongodb` | `mongodb`/`file`/`mysql`；`file` 为 SQLite 实现 |
| `store.path` | `./data/accounts.db` | SQLite 数据库文件路径（首次启动自动从旧 `accounts.json` 迁移） |
| `mysql.*` | - | MySQL store 连接参数；例如 `hk4e_sim` 库、同名用户 |
| `mongodb.*` | - | MongoDB 连接与库/集合 |
| `admin.apiTokenEnv` | `SDK_ADMIN_TOKEN` | bootstrap 管理员 token 的环境变量名 |
| `admin.apiToken` | `` | 不建议在文件里填写，优先环境变量 |
| `lockout.*` | 5/60s/2x/24h | 登录失败锁定阈值与指数退避 |
| `deviceBinding.*` | 开启 | 游戏登录设备绑定 |
| `playerSession.*` | 7 天/单点 | sessionKey 有效期 |
| `email.*` | console | 邮件通道：`console`/`smtp`/`resend`/`sendmail` |
| `maintenance.*` | 关闭 | 维护模式与拦截范围 |
| `cloudflareAccess.*` | 关闭 | Admin 面板 CF Access 校验 |
| `antiCheatWatcher.*` | 开启 | gameserver 反作弊日志联动封禁 |
| `gameDatabase.*` | `../dispatch/conf/dispatch.xml` | 游戏 MySQL 凭据来源或显式连接 |
| `muip.*` | `127.0.0.1:20011` | MUIP 在线人数查询 |
| `redis.*` | db15 | 限流/注册 token 存储 |
| `turnstile.*` | 关闭 | Cloudflare Turnstile |
| `http.*` | 64KB/15s/200 | 请求体与连接限制 |
| `keysPath` | `./keys` | 密钥目录 |
| `gameVersion` | `3.2.0` | `/status/server` 展示的版本 |

## Web 注册策略

`web.registration.mode`：

- `open`：开放注册；
- `invite`：需要一次性邀请码（`requireInviteCode=true`）；
- `closed`：关闭注册。

`requireToken` 开启时，`GET /register` 下发绑定 IP、单次使用的注册 token。
`requireEmail` 开启时，注册/换绑邮箱需要邮箱验证码。

## 环境变量

| 变量 | 用途 |
| --- | --- |
| `SDK_CONFIG_PATH` | 指定配置文件路径 |
| `SDK_LOG_LEVEL` | 覆盖日志级别 |
| `SDK_TURNSTILE_SITE_KEY` / `SDK_TURNSTILE_SECRET_KEY` | Turnstile siteKey/secret |
| `SDK_TURNSTILE_ENABLED` | `true`/`false` 开关 |
| `SDK_REDIS_PASSWORD` | Redis 口令 |
| `SDK_MYSQL_HOST` / `SDK_MYSQL_PORT` / `SDK_MYSQL_USER` / `SDK_MYSQL_DATABASE` / `SDK_MYSQL_PASSWORD` | MySQL store 连接参数与口令 |
| `SDK_GAME_DB_HOST/PORT/USER/PASSWORD/DATABASE` | 游戏库连接 |
| `SDK_EMAIL_TRANSPORT` / `SDK_EMAIL_FROM` | 邮件通道与发件人 |
| `SDK_SMTP_*` | SMTP 参数 |
| `SDK_RESEND_API_KEY` | Resend API key |
| `SDK_MUIP_HOST/PORT/REGION/SIGN_SECRET` | MUIP 参数 |
| `SDK_CF_ACCESS_*` | Cloudflare Access 参数 |
| `SDK_ADMIN_TOKEN` | bootstrap 管理员 token |
| `GM_TOKEN` | 独立 GM 工具 API token；未设置时进程启动会打印一次性 token |
| `SDK_MAINTENANCE_ENABLED` | 维护模式开关 |

## 示例

```bash
export SDK_TURNSTILE_SECRET_KEY='0x...'
export SDK_REDIS_PASSWORD='change-me'
export SDK_GAME_DB_PASSWORD='change-me'
export SDK_ADMIN_TOKEN='long-random-bootstrap-token'
export SDK_LOG_LEVEL=info
npm start
```
