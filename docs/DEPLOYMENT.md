# 部署指南

## 前置条件

- Node.js 18+；
- 可选：MongoDB（默认 store）、Redis（限流）、MySQL（游戏库/账号）；
- 与客户端补丁配套的密钥目录 `keys/`；
- 公网域名与 TLS 证书（建议 nginx 或 Cloudflare Tunnel 终结）。

## 安装

```bash
cd sdkserver-prototype
cp config.example.json config.json
vi config.json
npm install
npm test
npm start
```

若使用 MySQL store（`store.type=mysql`），只需在 `config.json` 的 `mysql.*` 中填写
库名、同名用户与口令；服务启动时会自动创建 `sdk_*` 全套表，无需手工建表。

## systemd

示例（`/etc/systemd/system/genshin-sdk.service`）：

```ini
[Unit]
Description=WDGenKit SDK Server
After=network.target mongod.service redis-server.service

[Service]
WorkingDirectory=/opt/sdkserver-prototype
ExecStart=/usr/bin/node src/server.js
EnvironmentFile=/etc/genshin-sdk.env
Restart=on-failure
RestartSec=3
User=sdk
Group=sdk
NoNewPrivileges=true
PrivateTmp=true
UMask=0077

[Install]
WantedBy=multi-user.target
```

`/etc/genshin-sdk.env` 权限应为 `600`，内容只放环境变量：

```bash
SDK_ADMIN_TOKEN=...
SDK_REDIS_PASSWORD=...
SDK_GAME_DB_PASSWORD=...
SDK_TURNSTILE_SECRET_KEY=...
```

## nginx

```nginx
server {
  listen 443 ssl http2;
  server_name sdk.example.com;

  ssl_certificate     /etc/ssl/private/fullchain.pem;
  ssl_certificate_key /etc/ssl/private/privkey.pem;

  location / {
    proxy_pass http://127.0.0.1:2888;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

真实 C++ dispatch 的 `query_cur_region` 也应通过独立 server block 或同一域名路径回源
dispatch 的 HTTP 端口。

## 自动备份

仓库内提供 systemd 备份单元示例：

```bash
cp deploy/genshin-sdk-backup.service /etc/systemd/system/
cp deploy/genshin-sdk-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now genshin-sdk-backup.timer
```

备份内容包括 MongoDB 集合（或 MySQL `sdk_*` 表）、`t_player_uid` 与 `config.json`，保留最近 30 份，
输出到 `backups/auto/`（该目录不提交 git）。

## 上线检查清单

- [ ] `npm test` 全部通过；
- [ ] `keys/` 已放置且权限为 `600/700`；
- [ ] 数据库/Redis/管理员 token 已轮换并通过环境变量注入；
- [ ] 只监听回环地址，公网入口仅经 HTTPS 反向代理；
- [ ] Turnstile/CF Access 配置生效；
- [ ] 备份 timer 已启用；
- [ ] 客户端完整走通 `query_region_list → dispatch → login/verify → combo → gateserver`。
