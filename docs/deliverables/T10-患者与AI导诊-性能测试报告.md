# T10 集成测试报告（性能测试部分）

**被测子系统：患者相关读服务 + T4-1 AI 导诊**

| 项目 | 内容 |
| --- | --- |
| 测试轮次 | 性能测试第 1 轮（WebRunner 阶梯负载） |
| 测试日期 | 2026-12-26（19:03:57—19:08:43，北京时间） |
| 测试工具 | Leming WebRunner 6.0 应用系统性能测试工具（试用版） |
| 测试脚本 | `scripts/perf/webrunner/patient_read_path.py`、`scripts/perf/webrunner/triage_chat.py` |
| 测试任务 | `CC_PatientReadPerf`、`CC_AITriagePerf` |
| 测试环境 | Windows 11 + Docker Compose 全栈，接口地址 `http://127.0.0.1:8080`，AI 模式 `SPRING_AI`（DeepSeek，真实模型） |
| 本轮结论 | 两个场景均 0 失败；患者读链路峰值阶梯 522.83 TPS，最大并发 50 VU；AI 导诊峰值阶梯 6.13 TPS，最大并发 10 VU；未出现错误 |

> 本报告对应 WebRunner 性能测试部分，与《T10 集成测试报告（功能测试部分）》配套使用。性能数据均取自 WebRunner 测试历史/看板及工具导出的交易记录；患者端口令不写入本报告。

---

## 1. 测试目标与范围

本组负责“患者相关”和“AI 导诊”子系统，性能测试重点回答：

1. 患者端的认证鉴权、患者信息/档案查询、科室/排班热读在阶梯并发下是否能稳定响应；
2. T4-1 AI 导诊对话（`POST /api/ai/agent/triage/chat`）在真实模型模式下，多用户并发时的响应时间、吞吐和错误率；
3. WebRunner 脚本、负载场景和检查点是否可重复使用，能否直接补入 T10 性能测试章节。

**纳入本轮压测：**

- 患者读链路：`GET /api/auth/me`、`GET /api/patient/info`、`GET /api/patient/profile`、`GET /api/catalog/departments`、`GET /api/catalog/schedules/available`；
- AI 导诊首轮对话：`POST /api/ai/agent/triage/chat`。

**未纳入本轮：**

- 登录/图形验证码接口（压测前一次性换取 Token，避免验证码和登录防护干扰业务容量指标）；
- `triage/confirm`、挂号创建/取消等写入链路（一次性 `confirmationToken` 不适合重复并发压测，功能测试已覆盖真实写入与重放拦截）；
- 患者档案修改、预问诊写消息、T4-2 处方助手、T4-3 病历助手；
- 医院院区 WiFi/公网网络条件、长时间稳定性及故障注入。

---

## 2. 测试环境与工具限制

### 2.1 环境

| 项 | 取值 |
| --- | --- |
| WebRunner | Leming WebRunner 6.0，内部版本 6.7.60，试用授权 |
| 授权限制 | `max_user=50`、`max_node=1`、`max_worker=1`；`check_licence` 显示有效 |
| 负载节点 | 本地单节点，`127.0.0.1:50000` |
| 被测应用 | `api-gateway` 及患者、AI、认证、目录、挂号相关服务，均为 Docker Compose 运行 |
| AI 模式 | `SPRING_AI`，真实 DeepSeek 模型和 Spring AI Tool Calling |
| 测试账号 | `patient_demo`，`activeRole=PATIENT`，`patientId=1`；测试前获取一次 `accessToken` 供脚本复用 |
| 数据隔离 | 本轮患者读接口不修改业务数据；AI 导诊每次请求会新建预问诊会话/AI 审计记录 |

### 2.2 授权导致的范围调整

项目原有性能规划中使用 10/30/50/100 虚拟用户梯度。当前 WebRunner 试用授权的 `max_user=50`，因此：

- 患者读链路实际执行 **10 → 30 → 50 虚拟用户** 三阶负载，未执行 100 并发；
- AI 导诊采用真实大模型，考虑到外部模型费用、配额和结果可解释性，执行 **2 → 5 → 10 虚拟用户** 三阶负载，不把它当作纯内部服务能力上限；
- 单负载节点、本机回环访问，结果反映本机和当前容器资源条件下的表现，不等同于生产网络容量。

> 如果课程报告必须保留 100 并发一列，需要先升级 WebRunner 授权；当前试用授权下 50 是本环境可验证的上限。

---

## 3. 测试脚本与负载场景

### 3.1 WebRunner 脚本

两个脚本均采用 WebRunner 的标准 Python 脚本结构：`WebLoadMachine`、`WebScenario`、`WebSLA`、`SerialTransaction`、`BrowserAction`、`CFastHttpUser`，并使用 WebRunner 检查点校验响应。

- [`scripts/perf/webrunner/patient_read_path.py`](../../scripts/perf/webrunner/patient_read_path.py)
  - 负载：阶梯 10 → 30 → 50 用户，创建速率 5/10/10 用户/秒，每阶 30 秒；
  - 事务：5 个读接口，Action 中权重均为 1（等权混合）；
  - 检查点：HTTP 200、`$.code=SUCCESS`，`/api/auth/me` 额外检查 `$.data.activeRole=PATIENT`；
  - 无思考时间（think time），属于偏严格的接口容量测试。
- [`scripts/perf/webrunner/triage_chat.py`](../../scripts/perf/webrunner/triage_chat.py)
  - 负载：阶梯 2 → 5 → 10 用户，创建速率 1/1/2 用户/秒，每阶 30 秒；
  - 事务：`POST /api/ai/agent/triage/chat`，消息带唯一 perf 后缀；
  - 检查点：HTTP 200、`$.code=SUCCESS`、`$.data.scenario=TRIAGE_AGENT`、`$.data.stage=TRIAGE_CHAT`；
  - 不做 `confirm`，避免压出大量一次性令牌 409 污染错误率。

两个脚本通过固定的本地 Token 文件读取患者 accessToken，也支持环境变量覆盖；**Token 会在压测结束后失效或被清理，不进入脚本源码**。

### 3.2 任务与场景信息

| WebRunner 任务 | 任务编号 | 脚本 | 场景 |
| --- | --- | --- | --- |
| `CC_PatientReadPerf` | `T20261226190306551793` | `patient_read_path.py` | 阶梯负载 10/30/50，30 秒/阶 |
| `CC_AITriagePerf` | `T20261226190648374863` | `triage_chat.py` | 阶梯负载 2/5/10，30 秒/阶 |

---

## 4. 测试结果

### 4.1 总体结果

| 场景 | 并发阶梯（VU） | 事务/请求数 | 失败数 | 整体 TPS | 峰值阶梯 TPS |
| --- | --- | ---: | ---: | ---: | ---: |
| 患者读链路（5 接口等权） | 10 → 30 → 50 | 38,211 | 0 | 408.00 | 522.83（50 VU） |
| AI 导诊首轮对话 | 2 → 5 → 10 | 289 | 0 | 3.11 | 6.13（10 VU） |

- 患者读链路：WebRunner 测试记录开始/结束时间为 **19:03:57—19:05:32**，记录运行时长 1 分 33 秒；失败率 0%。
- AI 导诊：开始/结束时间为 **19:07:11—19:08:43**，记录运行时长 1 分 31 秒；失败率 0%。
- WebRunner 的 `errors.json` 中失败、异常、SLA 消息均为空；检查点全部通过。

### 4.2 患者读链路：接口汇总

| 事务 / 接口 | 请求数 | 失败数 | TPS | 时延：平均 / P95 / P99（ms） |
| --- | ---: | ---: | ---: | --- |
| AuthMe — `GET /api/auth/me` | 7,663 | 0 | 81.82 | 52.84 / 105 / 200 |
| PatientInfo — `GET /api/patient/info` | 7,653 | 0 | 81.72 | 50.21 / 102 / 178 |
| PatientProfile — `GET /api/patient/profile` | 7,644 | 0 | 81.62 | 45.09 / 91 / 162 |
| CatalogDepartments — `GET /api/catalog/departments` | 7,630 | 0 | 81.47 | 43.84 / 89 / 170 |
| CatalogSchedules — `GET /api/catalog/schedules/available` | 7,621 | 0 | 81.37 | 47.96 / 100 / 175 |
| **5 接口混合合计** | **38,211** | **0** | **408.00** | **47.99 / 98 / 178** |

> 接口行的 TPS 为 WebRunner 事务统计中的累积值；合计 TPS 取 WebRunner 总览 `total_rps=408.00`。混合时延由 WebRunner 导出的完整交易明细计算，整体以 WebRunner 报告和汇总为准。

**阶梯过程（每阶 30 秒；按 WebRunner 导出的交易明细按开始时间落入各阶梯窗口计算）：**

| 阶梯 | 请求数 | 失败数 | TPS | 时延：平均 / P50 / P90 / P95 / P99（ms） |
| --- | ---: | ---: | ---: | --- |
| 10 VU | 7,020 | 0 | 234.00 | 38.53 / 27 / 60 / 76 / 175 |
| 30 VU | 14,480 | 0 | 482.67 | 44.52 / 41 / 69 / 82 / 150 |
| 50 VU | 15,685 | 0 | 522.83 | 53.80 / 46 / 89 / 109 / 189 |

> 90 秒阶梯结束后还有 **1,026** 个事务发生在 WebRunner 收尾窗口（约 5 秒），它们计入“整体结果”，不计入上述 3 个阶梯窗口。各阶梯窗口请求数 + 收尾窗口 = 7,020 + 14,480 + 15,685 + 1,026 = 38,211。

从 10 VU 到 30 VU，TPS 从 234.00 提升到 482.67；继续提升到 50 VU 时，TPS 只增至 522.83，平均时延从 44.52 ms 升至 53.80 ms，P95 从 82 ms 升至 109 ms。50 VU 以内无失败，但吞吐增长已经开始放缓。

### 4.3 AI 导诊首轮对话

| 事务 / 接口 | 请求数 | 失败数 | 整体 TPS | 时延：平均 / P50 / P95 / P99（ms） |
| --- | ---: | ---: | ---: | --- |
| TriageChat — `POST /api/ai/agent/triage/chat` | 289 | 0 | 3.11 | 1,707.76 / 1,225 / 3,637 / 3,993 |

**阶梯过程（每阶 30 秒）：**

| 阶梯 | 请求数 | 失败数 | TPS | 时延：平均 / P50 / P90 / P95 / P99（ms） |
| --- | ---: | ---: | ---: | --- |
| 2 VU | 19 | 0 | 0.63 | 3,182.11 / 3,103 / 3,655 / 4,680 / 4,680 |
| 5 VU | 86 | 0 | 2.87 | 1,702.52 / 1,227 / 3,450 / 3,794 / 3,993 |
| 10 VU | 184 | 0 | 6.13 | 1,557.97 / 1,210 / 3,268 / 3,590 / 3,925 |

AI 导诊在 2 VU 的第一阶梯只有 19 个请求，且包含服务/模型冷启动样本，因此平均时延偏高（3,182 ms）；后续阶梯请求量增加，平均时延反而下降到约 1.56—1.70 秒。10 VU 阶梯瞬时 TPS 为 6.13，整体 avg 为 1,707.76 ms，P95 为 3,637 ms，未出现超时、HTTP 失败或检查点失败。

**AI 模式说明：** 本轮响应 `mode=SPRING_AI`，时延包含真实 DeepSeek 模型推理、Spring AI Tool Calling 及服务编排时间；不能把该时延直接等同于纯内部 Controller/数据库处理时间。若需测内部确定性编排时延，应使用现有 k6/WebRunner 降级模式在 `DEGRADED` 下另跑一组，并单独标注。

### 4.4 WebRunner 界面证据

![图 1：WebRunner 测试历史中两次性能测试任务（2026-12-26）](evidence/webrunner-history.png)

![图 2：WebRunner CC_AITriagePerf 看板（2→5→10 虚拟用户、289 事务、0 失败、平均 1,707.76 ms、TPS 3.11）](evidence/webrunner-ai-dashboard.png)

---

## 5. 门限对照

按项目 [`scripts/perf/webrunner-scenarios.md`](../../scripts/perf/webrunner-scenarios.md) 中已有的门限对照：

| 接口 | 本轮 P95（ms） | 项目门限 | 错误率 | 结论 |
| --- | ---: | --- | ---: | --- |
| `/api/auth/me` | 105 | P95 ≤ 300 ms，错误率 <1% | 0% | 通过 |
| `/api/catalog/departments` | 89 | P95 ≤ 200 ms，错误率 <2% | 0% | 通过 |
| `/api/catalog/schedules/available` | 100 | P95 ≤ 300 ms，错误率 <2% | 0% | 通过 |
| `/api/ai/agent/triage/chat` | 3,637 | P95 ≤ 5,000 ms，错误率 <5% | 0% | 通过 |

`/api/patient/info`、`/api/patient/profile` 在该门限表中未单列阈值；本轮 P95 分别为 102 ms、91 ms、错误率为 0，结果为正常。

---

## 6. 结果分析

1. **患者读接口在本机环境下表现稳定。** 50 VU 阶梯 P99 为 189 ms，错误率为 0；单接口 P99 最高 200 ms（认证鉴权）。在本机回环和单负载节点条件下，WebRunner 可稳定驱动 50 虚拟用户，读链路主要开销为网关鉴权和数据库/Redis 访问。
2. **30→50 VU 出现吞吐边际递减。** TPS 只从 482.67 增至 522.83，平均/P95 时延同步上升。继续提高并发前，应重点关注网关线程池、AI 以外的数据库连接池、日志与审计写入等共享资源；本轮未采集主机 CPU/内存指标，不能据此定位具体瓶颈。
3. **AI 导诊在 10 VU 下仍无错误。** 但本轮为真实外部模型，时延波动与模型供应商、网络、提示词复杂度相关。2 VU 首阶梯请求少且含冷启动，不能据此判断容量拐点。
4. **检查点全部通过。** 说明成功请求不仅 HTTP 状态为 200，而且业务 `code=SUCCESS`、导诊场景/阶段和患者角色符合预期；失败数 0 可信度高于仅看 HTTP 状态。

---

## 7. 限制与后续建议

| 编号 | 限制/风险 | 说明 | 建议 |
| --- | --- | --- | --- |
| **P-01** | 无法执行 100 VU | 试用授权 `max_user=50`、`max_node=1` | 需要更高授权后再跑 100 并发；当前报告必须如实标注 50 VU 上限 |
| **P-02** | AI 负载压低 | 真实 DeepSeek 模式下只跑 2/5/10 VU，避免外部费用/配额影响；不能代表 AI 的内部极限 | 另跑 `DEGRADED` 或使用 Mock/限流环境测纯内部时延，并与 `SPRING_AI` 结果分开标注 |
| **P-03** | 单患者 Token | 所有请求沿用同一患者 Token，无法覆盖多用户数据隔离、Token 过期和刷新并发 | 后续准备多账号/Token 池，并测试 `/api/auth/refresh` 与过期场景 |
| **P-04** | 单机短时 | 本机回环、单负载节点、90 秒阶梯；没有跨机网络、长稳和峰值保持 | 生产前补长稳（≥30 分钟）、跨节点、故障注入和资源监控（CPU/Heap/连接池） |
| **P-05** | 读链路无思考时间 | 5 个读接口等权、无 think time，比真实页面访问更强；不能直接换算为线上用户容量 | 增加合理思考时间并按真实页面调用比例配置权重 |
| **P-06** | AI 写副作用 | 每次 `chat` 会新建预问诊/AI 审计记录；本轮未统计数据库增长量 | 后续检查会话/审计表增长与清理策略，避免长时间压测污染演示数据 |

此外，功能测试报告中记录的 **R-01（追问轮号源结构化结果与回复不一致）**、**R-02（取消后预问诊仍为 BOUND_REGISTRATION）** 属于功能一致性问题，本轮性能测试未重复覆盖。

---

## 8. 复现说明

1. **准备患者 Token**：登录一次 `patient_demo`，把响应 `data.accessToken` 写入 `scripts/perf/webrunner/patient-token.txt`；也可用环境变量 `CLOUDCLINIC_ACCESS_TOKEN` 或 `CLOUDCLINIC_TOKEN_FILE` 覆盖。Token 只在测试期间使用，不提交仓库。
2. **打开 WebRunner**：`D:\webrunner\webmanager.bat`（当前本机管理界面 `http://127.0.0.1:50000`）。
3. **创建任务**：进入「测试引擎」→「创建测试任务」→ 选择/上传对应 `.py` 脚本 → 输入任务名称（不能含空格）→ 下一步。WebRunner 会从脚本读取 `WebLoadMachine` 与 `WebScenario`，生成本地负载和阶梯场景。
4. **启动测试**：在任务卡片点击「开始测试」。由于脚本内的 `测试场景` 已定义阶梯，任务启动后按 10/30/50 或 2/5/10 自动运行。
5. **查看结果**：在「测试历史」或 Dashboard 看板查看失败数、TPS、时延曲线；测试历史源文件位于 `D:\webrunner\filestorage\history\<任务名>\<记录ID>\`。

> 当前 WebRunner 管理进程如未运行，请先启动；启动后可从首页或 `http://127.0.0.1:50000/static/webrunner/tasks.html` 进入测试引擎。客户端 Token 过期后需要重新登录并覆盖 Token 文件。

---

## 9. 附件

- 性能汇总（由 WebRunner 结果生成）：[`evidence/webrunner-performance-summary-20261226.json`](evidence/webrunner-performance-summary-20261226.json)
- 患者读链路 WebRunner 原始统计（含采样快照）：[`evidence/webrunner-patient-read-20261226.json`](evidence/webrunner-patient-read-20261226.json)
- AI 导诊 WebRunner 原始统计（含采样快照）：[`evidence/webrunner-ai-triage-20261226.json`](evidence/webrunner-ai-triage-20261226.json)
- WebRunner 测试历史截图：[`evidence/webrunner-history.png`](evidence/webrunner-history.png)
- WebRunner AI 看板截图：[`evidence/webrunner-ai-dashboard.png`](evidence/webrunner-ai-dashboard.png)
- 性能脚本：[`scripts/perf/webrunner/patient_read_path.py`](../../scripts/perf/webrunner/patient_read_path.py)、[`scripts/perf/webrunner/triage_chat.py`](../../scripts/perf/webrunner/triage_chat.py)

**统计说明：** WebRunner 本次导出的 5 个 `transaction_*_success.csv` 文件内容相同（每个文件均包含全部事务记录），本轮阶梯指标只取其中一份完整交易明细计算，避免重复计数；“整体结果”采用 WebRunner 汇总统计。阶段 P95 与整体 P95 采用的分位数算法可能略有差异。AI 看板的任务创建时间 19:06:56 与实际开始时间 19:07:11 不同，前者是任务创建时间，后者是压测启动时间。
