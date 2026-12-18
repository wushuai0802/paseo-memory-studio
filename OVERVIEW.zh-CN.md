# 记忆工作台（Memory Studio）

Memory Studio 为 Paseo 提供跨 Agent 持久化共享记忆、开新窗自动上下文注入、零额外 Token 上下文护栏、双模式接力交接，以及本地自托管可视化记忆工作台。

## 存储模式

插件支持通过设置页切换可插拔存储后端：

- **本地零配置存储（`local`，默认）**：数据直接保存在插件本地目录，优先使用 Node 内置 SQLite WAL 模式（`node:sqlite`），在旧运行时下自动无缝回退至原子化 JSON 文件（`memory-store.json`）。
- **自托管 HTTP 服务（`self-hosted`）**：对接自行部署的 [`mcp-memory-service`](https://github.com/doobidoo/mcp-memory-service) 实例，使用自定义端点与认证密钥。
- **云端存储预留桩（`cloud`）**：v1.0.0 仅保留接口骨架，默认离线且不产生任何外发网络请求。

## 核心能力

- **跨 Agent 自动注入**：在打开会话（支持按需开关 `Claude Code`、`Codex`、`Antigravity`）时，自动聚合当前项目的未完成待办、权威基线槽位（`slot:<project>:master`）、全局个人偏好、近期避坑记录与最近更新。
- **工作区与存储域路由**：将工作目录自动路由至 `work`、`personal`、`global`、`default` 或本地项目注册表中定义的自定义小写存储域，避免不同项目记忆互相污染。
- **零 Token 上下文护栏**：在本地按上下文占用百分比、总 Token、压缩次数与对话轮次执行分层阈值提醒（如默认 `45%` 提醒 / `80%` 危急警告），不调用外部模型解析。
- **双模式接力交接**：
  - **极速本地提炼（Fast Extract，0 Token）**：直接读取本地会话记录提炼进展与待办，自动脱敏密钥后写入交接记忆与本地归档文件，并开启干净的新会话。
  - **引导规范交接（Clean Relay）**：生成交接提示，让当前会话主动收口定稿后再打开新窗接力。
- **可视化 Web 工作台**：内置中心导图分诊、项目上下文预览与待办勾选、全局习惯与结构化错题（错因 -> 正解）、安全合并整理（自动保护核心标签）、路径熔断测试与脱敏审计流。

## 隐私与安全边界

- **本地回环默认绑定**：Web 工作台默认仅监听 `127.0.0.1`（`webConsoleBindPrivateNet: false`），私网地址绑定须手动开启，严禁监听 `0.0.0.0`；所有写操作接口强制校验 Host 与 `X-Memory-Studio: 1` 请求头防跨站伪造。
- **敏感路径熔断器**：进入 `~/.ssh`、`~/.aws`、`~/.gnupg`、`~/.codex`、`~/.claude`、`/secrets/` 等凭据目录时自动停止记忆读取与写入。
- **密钥检测与脱敏**：写入记忆、草稿、交接摘要与 `audit.jsonl` 审计日志前统一扫描常见 API Key / Bearer Token / 私钥 / 明文密码特征并拦截或脱敏。
- **可选联动默认关闭**：读取外部 CLI 配置探测端点（`allowToolCredentialProbe`）与联动 Paseo Bots（`enableBotsIntegration`，且自动剥离 `apps`/凭据字段）均默认关闭。

## 数据与语言

- **本地数据范围**：仅保存于 Paseo 插件数据目录下的本地库（`memory.sqlite` / `memory-store.json`）、`project-registry.json`、`triage-drafts.json`、`audit.jsonl` 与 `handoffs/*.md`。
- **语言支持**：内置英文（默认）与简体中文界面，可在插件设置或 Web 工作台顶栏随时切换。
