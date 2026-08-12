# WDGenKit SDK Server

轻量、可独立部署的 hk4e（V3.2）登录/分发服务，兼容旧 Grasscutter SDK 的客户端登录协议，
在客户端与真实 C++ 服务端之间承担账号鉴权、会话签发、区服分发和 Web 账号管理。

## 功能

- 区服分发：`GET /query_region_list`，protobuf 输出与旧 SDK 抓包 golden 响应字节级一致；
- 游戏登录：`shield/api/login`（明文与 `is_crypto=true` RSA 密文）、`shield/api/verify`、
  `combo/granter/login/v2/login`；
- 账号体系：注册/登录/改密/邮箱绑定/设备绑定/登录码/找回密码，支持邀请码与维护模式；
- 管理后台：管理员账号、审计日志、封禁/解封、邀请码（普通管理员每日限额、超级管理员不限）、GM 工具（`/admins/gm`）；
- 安全防护：Turnstile、Cloudflare Access、限流、账号锁定、封禁同步、反作弊日志联动；
- 存储：MongoDB（默认）、SQLite（原 FileStore）、MySQL 三种 store；三种模式接口与功能一致；游戏 UID 与 `t_player_uid` 注册预绑定；
- 运维：自动备份、MUIP 在线人数、环境变量覆盖敏感配置、可调日志级别。

## 文档

- [架构说明](docs/ARCHITECTURE.md)
- [配置参考](docs/CONFIGURATION.md)
- [部署指南](docs/DEPLOYMENT.md)
- [接口文档](docs/API.md)
- [运维手册](docs/OPERATIONS.md)
- [安全说明](docs/SECURITY.md)
- [测试指南](docs/TESTING.md)

## 快速开始

要求 Node.js 22+（SQLite 驱动依赖），可选 Redis/MongoDB/MySQL。

```bash
cp config.example.json config.json   # 按需修改
# 将配套密钥放入 keys/（见 keys/README.md，不要提交 git）
npm install
npm test
npm start
```

默认监听 `::1:2888`。公网接入建议由 nginx/Cloudflare Tunnel 终结 TLS 后回源本服务。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `src/` | 服务端源码 |
| `gm/` | 跨平台 GM 工具（可独立运行或嵌入管理后台） |
| `test/` | 回归测试与 golden fixture |
| `tools/` | 迁移、备份、UID/抓包分析工具 |
| `deploy/` | systemd 示例单元 |
| `config.example.json` | 可提交的配置模板（无任何真实密钥） |
| `keys/` | 运行时密钥目录（git 忽略） |

## 安全提示

- `config.json`、`keys/`、`data/accounts.db`、`data/accounts.json`、`backups/` 均不纳入 git；
- 上线前必须轮换数据库口令、Redis 口令、管理员 token、邮件/验证码密钥；
- 私服密钥与客户端补丁配套，不能重新生成，更不能公开提交；
- 默认只监听回环地址，公网入口应通过反向代理并启用 HTTPS。

## 协议说明

本服务**不代理游戏协议**：`query_region_list` 只下发真实 C++ dispatch 地址；
客户端随后访问 dispatch → gateserver，SDK 仅完成登录与 combo token 交换。
gateserver 当前配置为 `IsSkipSDKVerifyWhenHttpFailed=true`，且实测不会反向回调 SDK verify。

## License

项目为内部/私有部署用途，未指定开源许可证。对外发布前请先与维护者确认授权范围。
