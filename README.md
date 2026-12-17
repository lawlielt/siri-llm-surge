# Siri 大模型 · ChatGPT 订阅

在已经有「千问」入口的 iPhone 上，用 Surge 将 Siri 对话、写作工具的撰写和视觉识图交给所选模型。每项可以单独开关。手机直接连接服务商，无需 Mac 或自建服务器。本版尚未完成 iPhone 真机验证。

## 通过 URL 安装

复制下面这行到 Surge 的「模块 → 安装新模块 → URL」。Surge 会自动下载同一版本的五个脚本，无需解压或手动导入 JS。

```text
https://raw.githubusercontent.com/lawlielt/siri-llm-surge/main/Siri.LLM.sgmodule
```

1. 停用其他 Siri 大模型模块，启用新模块、脚本和 MITM。仅信任自己在 Surge 中生成的 CA。模块只添加三个千问和图片相关的域名，不需要对 OpenAI 域名解密。
2. 打开 iOS「设置 → 千问 → 反馈与申诉 → 模型」。选择「ChatGPT 订阅」，旧设置可能覆盖默认项。如已有 API Key，可在同一页选择对应服务商，跳过订阅登录。
3. 订阅登录需要在同一台 iPhone 安装 [a-Shell](https://apps.apple.com/cn/app/a-shell/id1473805438)。点「使用 ChatGPT 登录 → 复制 a-Shell 命令」，去 a-Shell 粘贴运行。命令下载[本机回调脚本](login/v1.py)，通过 SHA-256 校验后启动。
4. 回到模型页，点「打开本机授权页」。核对两个页面上的识别码相同，再到 OpenAI 官方页面授权 Siri LLM iPhone。复制配对结果回模型页，点「完成授权」，如出现「保存」就点保存。
5. 点「测试连接 → 发送测试」，预期回复 pong。日常只需保持 Surge 运行。若回调卡住，先切回 a-Shell 让它恢复运行，再回 Safari。若超过 10 分钟，取消后重新发起登录。

## 手机上检查模块

- 从 1.7.2 起，登录校验不依赖 Surge 提供 `crypto.subtle`。如果脚本没有安全随机数接口，Safari 会为本次登录生成随机字节。登录回调和令牌校验仍在手机上完成。更新后请关闭旧面板，从 Safari 重新打开模型页。

- 在 Safari 打开[检测页](https://oauth2-open.qianwen.com/siri-llm/check)。显示 `SiriLLM.web OK` 后可[直接进入模型设置](https://oauth2-open.qianwen.com/siri-llm/model)。这两个入口需要 1.7.1 或更新版本，均由本机 Surge 处理。
- 如果仍然看到千问网页或空白页，检查 Surge 的脚本总开关和脚本下载状态，再检查最近请求。命中 MITM 域名只说明开始解密。检测请求还应由 SiriLLM.web 响应。请勿分享含令牌的链接、请求头或 Cookie。

## 权限、隐私与费用

- [OpenAI 订阅授权](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)需要本机回调。脚本只监听 127.0.0.1 的 18453 端口，匹配成功后自动结束。重新授权或切换账号时需要再次运行。请勿分享配对结果、面板链接、脚本存储或抓包记录。
- 凭据保存在 Surge 脚本存储中，同环境的其他脚本可能读取。请仅安装可信脚本。已开启的请求和相关上下文会发送至所选服务商。关闭某项接管会将该项请求交还千问。卸载前可在模型页「退出账号」，也可在 ChatGPT 设置的使用情况里撤销授权。
- 联网搜索取决于账号和模型。[订阅接口](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations)暂不支持直接生图和编辑。默认返回提示词，需自行在 ChatGPT 中完成。另配绘图 API 并打开对应开关会单独计费。
- 后续版本在 Surge 中更新模块。每版模块使用固定 Git 提交的脚本地址。

## 开发

Node.js 22 或更新版本。执行 `npm ci`、`npm test`、`npm run build`，提交源码及 dist 后再执行 `npm run module` 并提交生成的模块。发布到其他仓库时需调整构建脚本和模型页中的下载地址，并重新校验登录脚本摘要。

基于 [SirilLM/siri-llm](https://github.com/SirilLM/siri-llm/tree/23b18610cf9debde62db45addc9675fd23b4b366) 修改，新增订阅登录和手机授权流程。保留原作者 [MIT 许可](LICENSE) 和[第三方声明](NOTICE)。本项目由社区维护。
