# Harness Bench × DeepSeek Harness Adapter

一个面向 [Harness Bench](https://bench.ainami.tech) 的 **DeepSeek Harness（DSH）headless Agent 适配器**：把 Runner 的临时模型网关接到 DSH，让 DSH 自主使用搜索、网页抓取、文件处理、图像理解和子代理工具解题，最后把答案与结构化轨迹交回 Runner。

本仓库只包含可复用的**第一方代码、提示词与配置参考**，不包含 DSH 本体、登录态、第三方插件二进制或任何真实跑分密钥。

## 项目背景与目标

DeepSeek Harness 的 headless 模式适合运行长任务，但直接接到评测平台时有几处工程缺口：

1. Runner 的模型网关返回完整的非流式 JSON，而 DSH 的模型适配层按流式 SSE 解析；
2. 平台按题限时并要求结构化的工具调用轨迹，DSH 默认只打印最终答案；
3. 长任务里，根 Agent 可能已经完成作答，但后台子代理仍在运行，导致整轮被拖到超时；
4. 模型偶尔在内部推理中用满输出预算，返回空正文和空工具调用，造成本题失败；
5. 多代理并行时可能出现“仍在活跃处理”与“真的卡住”难以区分，需要外部观察和可恢复的中断点。

本项目的目标是搭一个**能稳定运行、可观察、可复盘、可恢复**的 DSH headless 评测适配器：让 DSH 自主使用搜索、网页抓取、文件处理、图像理解与子代理工具完成研究型任务，同时保留完整的工具调用证据。

## 主要工作

- **协议适配**：实现 JSON → SSE 的本地回环桥，转发 `tools`、`tool_calls`、`reasoning_content`、`usage` 等字段，并将 Runner 指定的模型与临时凭证注入每次运行的动态 overlay。
- **轨迹与产物收集**：把 DSH 的 `--json` 事件投影成 Runner 要求的 `trace.jsonl`；在题目工作目录外保存运行日志，自动收集本轮生成或修改的产物并控制总大小。
- **最终答案可靠性**：先观察到“根只说等待报告、子代理稍后结束后根才作答”的误提交风险，因此没有采用粗暴的“根第一条消息就退出”；改为只在根提交正式最终答案标记且该 turn 完成后结算，并清理后台子代理。
- **模型空响应恢复**：通过实际失败样本定位到上游可能以不同 `finish_reason` 表示推理耗尽，改用“无正文且无工具调用”这一行为特征触发一次带更强行动指令的恢复。
- **外部监测与恢复策略**：把观测数据与模型解耦，不裁剪工具、不注入硬性中断请求；由独立进程依据提交活动与预算判断是否暂停。根据一次大规模枚举题反复延迟汇总的真实日志，调整宽限时间，避免把“仍在产出”的任务误杀，同时保留硬保护线防止平台超时。
- **本地回归**：用回环 mock 网关重放三类关键时序：慢子代理 + 根正式作答、根先等待子代理再作答、上游仅返回 reasoning 的空响应。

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
| `test/q4-probe/probe_final_marker.py` | 最终保留的本地回归：针对最终答案结算/空响应恢复（`early`、`waiting`、`empty` 三种场景），不访问正式题目或消耗平台额度 |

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

从工程指标看，这一轮中：

- 早期暴露的后台子代理拖尾、推理耗尽空响应、平台 409 未结算和单题运行偏慢都在日志里有明确的失败现场，并分别做了针对性修复或重试；
- 看门狗在长时间枚举题上触发了暂停并保存现场；检查证明它不是死锁，而是子代理报告陆续到达后根 Agent 在汇总。据此放宽软阈值后，该题在 165.98s 成功完成；
- 最后一批 Q15–Q20 六题连续成功，说明修复后整轮可以跑完，而不是只挑简单题。

## 局限与反思

- **成绩尚未确认**：提交成功只是受理；需以平台最终评判为准，本项目不宣称满分。
- **平台与依赖耦合**：代码面向 Windows 上的 DeepSeek Harness 与 Harness Bench Runner；DSH 更新后私有 CLI 参数或会话格式可能变化。仓库不包含 DSH、Node、Runner、第三方插件及其安装包，因此它不是脱离环境即可 `npm install && run` 的独立产品。
- **看门狗阈值是经验值**：过紧会误杀正在汇总的重任务，过松则可能来不及在平台硬截止前保护。当前参数来自有限的真实日志，不是对所有题型的保证。
- **正确性仍取决于模型与证据**：适配器能避免把中间话当最终答案、能恢复空响应、能保留轨迹，但不能替代事实验证；平台仍可能对答案内容判定错误。
- **未做跨机器/跨版本自动化测试**：验证主要是本机真实跑分、会话事件复盘和三个确定性 mock 回归；没有覆盖所有异常网关行为。

本题库、模型版本和分数都会变化；本仓库不保证任何 benchmark 成绩。
