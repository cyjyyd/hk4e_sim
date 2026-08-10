# Keys

本目录**不纳入 git**。服务启动前必须把与客户端补丁配套的密钥放到这里：

- `dispatchKey.bin`、`dispatchSeed.bin`
- `SigningKey.der` / `SigningKey.pem`
- `auth_private-key.der` / `auth_private-key.pem`、`auth_public-key.pem`
- `secretKey.bin`、`secretKeyBuffer.bin`
- `game_keys/*.pem`、`game_keys/*_Pub.der`

这些密钥来自旧 SDK 发布包，与已补丁客户端配套，**不要重新生成**；
任何情况下都不要把私钥提交到 git 或公开仓库。
