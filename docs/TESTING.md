# 测试指南

## 运行

```bash
npm test
```

当前包含 14 组测试文件，覆盖：

- 登录/错误密码/RSA `is_crypto`/verify/combo；
- MySQL store 全接口读写，以及“注册 → 登录 → verify → combo”端到端链路；
- SQLite store（原 FileStore）自动从旧 `accounts.json` 迁移；
- 注册 UID 分配与 `t_player_uid` 预绑定；
- `query_region_list` 与抓包 golden fixture 字节级对比；
- 邀请码、维护模式、CF Access、Turnstile、邮件、反作弊、MUIP；
- 管理/账号中心页面脚本语法与品牌一致性。

## 密钥依赖

`keys/` 不提交 git。缺少密钥时，依赖密钥的测试文件会自动整体 skip：

- `test/golden.test.js`
- `test/login.test.js`
- `test/maintenance.test.js`
- `test/invite.test.js`
- `test/cf-access.test.js`

其余测试（proto、pages、config、email、muip、anticheat）不依赖密钥。

MySQL 回归测试读取 `config.mysql`，连接失败时自动 skip；
本地验证需要 `hk4e_sim` 库可访问（测试数据会在用例结束后清理）。

## 配置依赖

没有 `config.json` 时，`src/config.js` 自动回退 `config.example.json`，
因此干净克隆也可以跑不依赖密钥的测试。

## 新增测试

- 游戏协议响应变更必须同步更新 `test/fixtures/query_region_list_golden.b64`；
- 涉及敏感字段（密码/token/密钥）的测试使用 `example.*` 或临时目录，不写入仓库；
- 新测试应能脱离真实 MongoDB/Redis/游戏服务运行（用 SQLiteStore 与 FakeGameDb）。
