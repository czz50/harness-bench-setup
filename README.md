# Harness Bench × DeepSeek Harness Adapter

一个面向 [Harness Bench](https://bench.ainami.tech) 的 **DeepSeek Harness（DSH）headless Agent 适配器**：把 Runner 的临时模型网关接到 DSH，让 DSH 自主使用搜索、网页抓取、文件处理、图像理解和子代理工具解题，最后把答案与结构化轨迹交回 Runner。

本仓库只包含可复用的**第一方代码、提示词与配置参考**，不包含 DSH 本体、登录态、第三方插件二进制或任何真实跑分密钥。

## 特性

- **非流式 → 流式桥接**：Runner 返回完整 Chat Completions JSON；适配器在 `127.0.0.1` 起临时桥，将其转换为 DSH 的 pi-ai 能消费的 SSE（含 `tool_calls`、`reasoning_content`、`usage`）。
- **Runner 限时传递**：`run-bench.py` 从 Runner 输出中读取每题的限时并原子写入小文件；只有适配器读取它来安排上下文时间提醒，不裁剪工具、不强制中断模型请求。
- **可审计轨迹**：把 DSH `--json` 事件转换成 Runner 接受的 `trace.jsonl`，本地保留 `events.jsonl`、`meta.json`、`dsh-stderr.txt`。
- **正式最终答案结算**：根模型只在交付正式答案时输出 `@@HB_FINAL@@`。适配器监控根会话的已提交事件；看到带标记且所在 turn 已完成，立即剥离标记并结算答案，同时清理仍在后台运行的子代理。它不会把“正在等子代理”等未标记进度消息当答案提交。
- **空响应恢复**：上游有时在内部推理用满输出上限后返回空正文、无工具调用的响应，且 `finish_reason` 不一定为 `length`。适配器对任何“既无正文也无工具调用”的响应都做一次更强的立即行动/作答提示并重试一次，记录 `lengthContinuationReasons`。
- **检索效率提示**：提醒根模型与子代理不要在已经超时或失败的抓取上反复串行等待，应及时换来源或工具。
- **外部看门狗**：`hb_watchdog.py` 独立于 Agent 运行；监控根与子代理会话的提交活动，只在超过最后提醒后长时间无进展或逼近硬截止时终止本轮，已受理的题由 Runner 保留。

> 看门狗不是模型内部限时器，也不改工具定义或请求内容。它只负责在整轮可能卡住时把进程停下，供人查看日志再决定是否续跑。

## 架构

```text
harness-bench.exe
  └─ monesy.exe (hb_agent_launcher.cs)
       └─ node hb_agent.mjs --baseurl <runner-model-gateway> --key <temporary> prompt <question>
            ├─ 本地 loopback bridge: Chat Completions JSON → SSE
            ├─ spawn DSH Electron as Node: dsh-headless --profile bench --patch <overlay> --json
            │    ├─ 根 Agent: 搜索 / 抓取 / 读取 / 子代理
            │    └─ 子代理: 并行检索与研究
            ├─ 解析 stdout 事件 → trace.jsonl + <hb_result>{answer,trace}</hb_result>
            └─ 额外监控根会话 → 正式答案标记 → 清理后台子代理
  └─ run-bench.py: 透传 Runner 输出并提取每题限时
hb_watchdog.py: 读取运行目录与会话活动，异常时停止 harness-bench 进程树
```

模型调用走 Runner 给出的网关和其临时环境；DSH 的搜索/抓取子进程设置 `NO_PROXY=*` 直连公开网络源，因此不需要额外的用户代理。

## 文件

| 路径 | 用途 |
|---|---|
| `hb_agent.mjs` | 核心适配器：参数/模型发现、循环桥、最终答案结算、空响应恢复、轨迹生成 |
| `run-bench.py` | Runner 包装器：转限时给适配器，继续使用普通 `run` / `--resume` |
| `hb_agent_launcher.cs` | Windows 小型 `monesy.exe` 启动器；DSH 自带 Node 运行 `hb_agent.mjs` |
| `hb_watchdog.py` | 外部监测：软/硬阈值、提交活动检测、暂停前状态记录 |
| `examples/bench/cordis.patch.yml` | 跑分用 DSH profile 的第一方覆盖层参考（模型 bridge 参数由适配器动态生成） |
| `examples/bench/package.json.example` | profile 依赖与 bundle 清单示例；文件依赖需按本机位置调整 |
| `skills/` | 第一方轻量提示词资产：准确率优先、网页/浏览器研究、图像、数据表、统计、逻辑、结构化输出 |
| `test/` | 本地 mock 网关测试，不访问正式题目或消耗平台额度 |
| `test/q4-probe/probe_final_marker.py` | 针对最终答案结算/空响应恢复的本地回归（`early`、`waiting`、`empty` 三种场景） |

## 依赖与环境

- Windows 10/11，已安装 **DeepSeek Harness**，其安装目录默认在 `%LOCALAPPDATA%\Programs\DeepSeek Harness`。
- DSH 自带 Node 24（适配器使用其 `zlib.zstdDecompressSync` 读取会话）。
- 一个隔离的 `DSH_HOME`，其中 `profiles/bench` 为本仓库适配的 headless profile；不要指向正在使用的桌面 profile。
- Harness Bench Runner（`harness-bench.exe`）和登录后的本机状态。
- 按需安装 profile 依赖：`dsh-free-search`、`dsh-web-search-pro`、`@anweat/dsh-browser`、`playwright-core` 等。第三方源码/二进制不在本仓库中。

适配器默认寻找自己所在目录下的 `dsh-home`。如移动仓库或 profile，请相应调整 `hb_agent.mjs` 顶部的 `DSH_HOME` / `DSH_ROOT`，或在启动器中设置 `HB_AGENT_SETUP_DIR`。

## 快速使用

以下命令在 PowerShell 中执行；示例名称 `final2025-bench@v1` 只是开发时使用的数据版本，请替换为账号可提交的数据 ID。

```powershell
# 1) 通过脚本所在目录部署 DSH profile；适配器每次运行会自行生成临时 overlay。
#    确保 profile 依赖可用（pnpm install，按需调整 package.json 中的本地依赖路径）。

# 2) 编译 monesy.exe（.NET Framework csc，或改用 dotnet build；输出放到 PATH 中）
csc.exe /out:monesy.exe /target:exe hb_agent_launcher.cs

# 3) 如需自动预检：先确认已读平台预检说明并同意；否则按交互提示输入 y。
$env:HARNESS_BENCH_ALLOW_INSPECTION = '1'

# 4) 开跑；普通 run 会自动续跑最近未交齐的一轮并跳过已受理题目
python run-bench.py run --data-id final2025-bench@v1 -- monesy

# 显式从指定跑分 ID 续跑
python run-bench.py run --resume <run_id> -- monesy
```

不要把 `--rerun` 当成续跑：它用于“交齐后从第一题重跑”，会重新开始一轮。

### 外部看门狗

```powershell
python hb_watchdog.py
```

- 最终调参：软提醒线为 `55% × budget + 12s`；从最后提醒起若有持续提交活动则继续放行，无进展达 `40s` 才软暂停；预算的 `96%` 为硬保护线（180s 题约 172.8s，600s 题 576s）。
- 暂停只写 `watchdog-events.jsonl` 和 `watchdog-state.json`；不删除已完成题，恢复时 Runner 按平台已受理进度跳过它们。
- 这些阈值是经验值，不是正确率保证。开发过程中曾用较紧阈值，发现大规模枚举/汇总任务本身可能合法运行超过150s，最终放宽到上述值。

## 本地回归测试

```powershell
$env:HB_NODE_EXE = 'C:\path\to\node.exe'   # Node 24；若 PATH 中 node 已是 24 可省略
python test/q4-probe/probe_final_marker.py early
python test/q4-probe/probe_final_marker.py waiting
python test/q4-probe/probe_final_marker.py empty
```

- `early`：子代理仍在慢操作，根已经提交带标记的正式答案 → 应立即结算，不等待子代理。
- `waiting`：根本先只说等待报告、不带标记 → 不应提前提交；子代理结束后根给出带标记答案才结算。
- `empty`：上游返回只有 reasoning、空正文/空工具调用且 `finish_reason=stop` → 应触发一次恢复并得到答案。

回归使用本地 loopback mock 网关，不发真实模型请求。

## 安全与隐私

- `.gitignore` 排除 `dsh-home/`、`backups/`、`vendor/`、运行日志、会话与平台绑定信息。
- Runner 的临时 `--key` 只存在于运行时环境变量与内存，不写入仓库或日志；调试 wire 文件也在适配器内脱敏。
- 不上传题目附件到第三方；不声称绕过访问控制、验证码或登录墙。
- 本仓库不附带开源许可证文件；默认保留全部权利。如需公开发布前请先选择许可证。

## 开发验证状态

开发期间以 `final2025-bench@v1` 做过一轮端到端验证：Runner 最终显示 **已提交 20/20**、无超时/格式错误/执行失败记录，最后一批平台开始评判时尚未返回最终分数。**“成功提交”只表示 Runner 受理，不等于每道题答对。**

本题库和模型分数会变化；本仓库不保证任何 benchmark 成绩。
