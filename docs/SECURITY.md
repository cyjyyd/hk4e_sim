# 安全说明

## 敏感数据边界

以下内容**绝不进入 git / GitHub**：

- `config.json`（含真实域名、可能的 token/口令）；
- `keys/` 全部私钥与种子；
- `data/accounts.db`/`data/accounts.json` 与 `backups/`（账号哈希、会话哈希、玩家数据）；
- `gm/config.json`、`gm/templates.json`、`gm/favorites.json`；
- `.env`、日志。

仓库内只提交 `config.example.json`，所有真实凭据通过环境变量注入。

## 密钥管理

- 密钥与客户端补丁配套，不能重新生成；
- 文件权限建议 `600`（目录 `700`）；
- 私钥泄露等同于客户端信任体系被破坏，应立即重新签发并重新补丁客户端。

## 网络与 TLS

- 服务默认只监听 `::1`，公网入口由 nginx/Cloudflare Tunnel 终结 TLS；
- `CF-Connecting-IP` 与 `X-Forwarded-For` 只信任回环来源；后者取反向代理追加的最后一跳，避免客户端伪造前缀；
- 请求体上限 64KB，带请求/头/keep-alive 超时与连接数上限。

## 认证与防滥用

- 密码使用 scrypt（兼容 bcrypt）；登录失败统一返回模糊提示，避免用户名枚举；
- `is_crypto=true` 时 RSA 解密失败直接拒绝，不再回退为明文口令；
- 管理后台与账号中心页面对用户名、设备 ID、维护提示等动态字段做 HTML 转义；
- 独立 GM 工具的 `/api/*` 需要 `GM_TOKEN`（或进程启动时打印的一次性 token）；
- 连续失败触发账号锁定与指数退避；
- 注册/登录/改密/发码均有 IP 与账号级限流；
- 注册要求一次性 token + 蜜罐字段，可选域名白名单；
- Turnstile 可保护注册、登录、找回密码、管理员登录与敏感操作；
- Admin 面板可用 Cloudflare Access（JWT/Service Token）前置保护。

## 数据存储

- `sessionKey`/`comboToken` 只存 `sha256$` 哈希；
- 管理 API 返回账号列表时脱敏；
- 审计日志记录注册、改密、封禁、管理操作。

## 上线前清单

1. 轮换 MySQL/Redis/Mongo 口令与管理员 token；
2. 确认 `SDK_TURNSTILE_SECRET_KEY` 与 `SDK_ADMIN_TOKEN` 只存在于环境文件；
3. 检查 `git status` 没有 `config.json`、`keys/`、`data/`、`backups/`；
4. 检查日志级别为 `info`（生产环境不要默认 `debug`）；
5. 定期备份并演练恢复。
