# 架构说明

## 定位

WDGenKit SDK Server 是客户端登录链路的第一跳，职责边界如下：

```
客户端
  │ 1. GET /query_region_list（本服务）
  ▼
SDK Server
  │ 2. 返回区服列表，其中 DispatchUrl 指向真实 C++ dispatch
  │ 3. POST shield/api/login 或 verify（本服务签发 sessionKey）
  │ 4. POST combo/granter/login/v2/login（本服务签发 combo_token）
  ▼
真实 C++ dispatch / gateserver（本服务不代理游戏协议）
```

## 核心模块

| 模块 | 职责 |
| --- | --- |
| `src/server.js` | HTTP 服务装配、Redis、游戏库、反作弊监听、在线人数轮询 |
| `src/routes.js` | 路由与业务逻辑（登录、注册、账号中心、管理 API） |
| `src/store*.js` | 账号/会话/审计持久化（MongoDB / SQLite / MySQL，接口与功能一致） |
| `src/game-db.js` | 游戏侧 `t_player_uid` 预留与封禁黑名单同步 |
| `src/proto.js` | `query_region_list` protobuf 编码 |
| `src/responses.js` | 与旧 SDK 对齐的固定响应与 canned 接口 |
| `src/crypto-utils.js` | RSA 密码解密、dispatch key XOR |
| `src/password.js` | scrypt/bcrypt 密码哈希 |
| `src/rate-limit.js`、`src/redis-rate-limit.js` | 内存/Redis 限流 |
| `src/anti-cheat-watcher.js` | 监听 gameserver 反作弊日志并自动封禁 |
| `src/muip.js` | 轮询 MUIP 获取在线人数 |
| `src/cf-access.js`、`src/turnstile.js` | Cloudflare Access 与 Turnstile 校验 |
| `gm/` | 独立 GM 工具，可嵌入管理后台 |

## 数据流要点

- 账号 UID 采用 9 位随机分配（`100000000~999999999`），注册时同时写入
  `db_hk4e_user_gio.t_player_uid` 作为玩家 UID 预绑定；
- `sessionKey`/`comboToken` 只保存 `sha256$` 哈希，不落明文；
- 审计日志写入 store（MongoDB `audit_logs`、SQLite `audit_logs`、MySQL `sdk_audit_logs`）；
- Redis db 15 用于限流/注册 token，与游戏侧 db 7 隔离；Redis 不可用时回退内存；
- `query_region_list` 的 golden fixture 保证协议字节级兼容，改动响应结构必须跑 golden 测试。

## 兼容性边界

- 目标协议：V3.2 客户端（`CNRELWin3.2.0`/`OSRELWin3.2.0`）；
- 密码 RSA 使用 `keys/SigningKey.der`（2048 位），不是旧的 1024 位 `auth_private-key.der`；
- combo `sign` 与旧服务端一致，不校验；
- gateserver 不反向回调 SDK verify，本服务不实现内部 verify 回调。
