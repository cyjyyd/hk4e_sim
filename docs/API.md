# 接口文档

## 游戏协议接口

| 方法与路径 | 说明 |
| --- | --- |
| `GET /query_region_list` | 返回 base64 protobuf 区服列表 |
| `POST /hk4e_global/mdk/shield/api/login` | 用户名+密码登录；支持 `is_crypto=true` |
| `POST /hk4e_global/mdk/shield/api/verify` | `uid+token` 恢复会话 |
| `POST /hk4e_global/combo/granter/login/v2/login` | 校验 sessionKey 并签发 combo token |
| `GET /status/server` | 状态、在线人数、版本、维护开关 |

`login` 请求体：

```json
{ "account": "username", "password": "base64-or-plaintext", "is_crypto": true }
```

`verify` 请求体：`{ "uid": "123456789", "token": "session-key" }`。
`combo` 请求体：`{ "app_id": 4, "channel_id": 1, "device": "...", "data": "{\"uid\":\"...\",\"token\":\"...\"}", "sign": "..." }`。

## 旧 SDK 兼容接口（canned）

以下接口返回与旧 SDK 一致的固定响应（未知路径返回 404）：

- `POST /hk4e_global/mdk/agreement/api/getAgreementInfos`
- `POST /hk4e_global/combo/granter/api/getConfig`
- `POST /hk4e_global/combo/granter/api/compareProtocolVersion`
- `POST /hk4e_global/mdk/shield/api/loadConfig`
- `POST /account/risky/api/check`
- `POST /data_abtest_api/config/experiment/list`
- `POST /hk4e_global/mdk/shopwindow/shopwindow/listPriceTier`
- `POST /log/sdk/upload`、`/sdk/upload`、`/sdk/dataUpload`、`/crash/dataUpload`
- `GET /admin/mi18n/plat_oversea/*`

## Web 页面

| 路径 | 说明 |
| --- | --- |
| `GET /` | 主页 |
| `GET /register` | 注册页（下发注册 token） |
| `GET /account` | 账号中心 |
| `GET /account/login` | 账号中心登录 |
| `GET /account/forgot-password` | 找回密码 |
| `GET /account/reset-password?token=...` | 重置密码 |
| `GET/POST /admins/login`、`/admins/pair` | 管理后台登录/配对 |
| `GET /admins` | 管理后台 |
| `GET /admins/gm` | GM 工具 |

## Web API

| 方法与路径 | 说明 |
| --- | --- |
| `POST /authentication/register` | 注册（username/password/email/inviteCode/emailCode/token） |
| `POST /authentication/login` | 旧网页登录兼容 |
| `POST /authentication/change_password` | 改密/首次设密 |
| `POST /authentication/forgot-password` | 发送重置邮件 |
| `POST /authentication/reset-password` | 重置密码 |
| `POST /authentication/logout` | 登出 |
| `POST /authentication/email-code` | 发送邮箱验证码 |
| `POST /account/auth/login` / `POST /account/auth/logout` | 账号中心登录/登出 |
| `POST /account/change-password` | 账号中心改密（需邮箱验证码） |
| `POST /account/bind-email` | 绑定/换绑邮箱 |
| `POST /account/unbind-device` | 解绑设备 |
| `POST /account/login-code` | 生成一次性游戏登录码 |

## 管理 API

认证方式：`x-admin-token` 或 `Authorization: Bearer <bootstrap/session>`。

| 方法与路径 | 说明 |
| --- | --- |
| `GET /admins/me` | 当前管理员 |
| `POST /admins/auth/logout` | 登出 |
| `GET /admins/accounts` | 账号列表（脱敏） |
| `GET /admins/accounts/:uid` | 单个账号 |
| `POST /admins/accounts/:uid/password` | 重置密码 |
| `POST /admins/accounts/:uid/ban` | 封禁 `{reason, durationMs}` |
| `POST /admins/accounts/:uid/unban` | 解封 |
| `DELETE /admins/accounts/:uid` | 删除账号并清理 `t_player_uid` 预留 |
| `GET /admins/audit` | 审计日志 |
| `GET/POST/DELETE /admins/admins...` | 管理员管理（superadmin） |
| `POST /admins/maintenance` | 维护模式开关 |
| `GET/POST /admins/invites...` | 邀请码管理 |
| `/admins/gm/api/*` | GM 工具代理 |

## 响应约定

- 游戏登录接口失败时 HTTP 200 + `retcode != 0`，与旧 SDK 行为一致；
- 未知路径统一 HTTP 404；
- 所有 JSON 响应带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`。
