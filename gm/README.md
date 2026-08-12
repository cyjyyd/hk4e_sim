# WDGenKit GM 工具（跨平台）

基于对 hk4e-GM（juliy819/hk4e-GM）编译产物的反编译复刻，使用 Node.js 实现，
同一份代码支持 Linux / macOS / Windows，通过浏览器使用。

## 启动

需要 Node.js 18 或更高版本。

- Linux / macOS：`node server.js`（或 `./start.sh`）
- Windows：`node server.js`（或双击 `start.bat`）

默认监听 `http://127.0.0.1:8765`，启动后会自动打开浏览器。
首次使用先执行 `npm install` 安装依赖（mysql2 / ssh2）。

也可以直接整合进 SDK 管理后台：登录管理后台后访问 `/admins/gm`，
页面与 API 走 SDK 的 `/admins/gm/api/*` 代理，受管理员登录与 Cloudflare Access 保护，
不需要额外启动本工具。

## 功能

- MUIP 连接设置：地址支持 **IP 或域名**，端口、区服、默认 UID、签名密钥均可配置；
- 连接测试与在线人数查询（MUIP cmd=1101）；
- 任意 GM 指令执行（MUIP cmd=1116，带目标 UID）；
- 角色 / 武器 / 物品 / 货币快捷面板；
- 邮件发送（MUIP cmd=1005，支持单个或批量 UID、附件字符串）；
- 指令模板：保存多条指令并一键批量执行；
- 内置原版 ID 数据文件：角色/武器/物品/怪物/实体/任务/秘境/圣遗物下拉联想；圣遗物 ID/主词条/副词条支持名称或 ID 模糊搜索，副词条可动态添加多条（客户端通常只显示 4 条）；
- 收藏持久化：按分类保存常用 ID，重启不丢失；
- MySQL 只读查询（UID 列表、自定义 SELECT / SHOW / DESCRIBE）；
- SSH 远程命令执行（连接测试、一键启停/重启服务、查看状态、自定义命令）；
- 执行日志面板。

所有 MUIP 请求都通过本工具本地代理发出，浏览器不直接接触 MUIP。

## 配置

首次保存设置会写入 `config.json`；模板保存在 `templates.json`。
若 MUIP 开启了签名校验，请在“签名密钥”填写与 GM 工具一致的密钥。
`config.json`、`templates.json`、`favorites.json` 属运行时数据，**不要提交 git**；
仓库只提供不含密钥的默认值，真实凭据请通过页面配置或环境变量提供。
