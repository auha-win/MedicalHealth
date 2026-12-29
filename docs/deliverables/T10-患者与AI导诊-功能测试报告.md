# T10 集成测试报告（功能测试部分）

**被测子系统：患者相关服务 + AI 导诊（T4-1）**

| 项目 | 内容 |
| --- | --- |
| 测试轮次 | 功能测试第 1 轮（接口集成 + 前端组件交互） |
| 测试日期 | 2026-12-26（接口实测 00:10:18—00:10:36；JUnit 回归 00:18—00:26，均为北京时间） |
| 测试对象 | `patient-service`、`ai-service`（T4-1 导诊）、`TriageAgentPanel.vue`，及认证、目录、挂号服务边界 |
| 测试方式 | 真实网关黑盒接口测试；前端组件测试；JUnit 5 回归测试 |
| 测试工具 | Node.js 24.18.1 自研接口测试脚本、Vitest 4.1.12 + Vue Test Utils、JUnit 5 / Spring Boot Test |
| 接口地址 | `http://127.0.0.1:8080`（`api-gateway`） |
| AI 运行模式 | `SPRING_AI`（DeepSeek，真实 Tool Calling） |
| 本轮结论 | 接口级 17/17 通过；前端全量 86/86 通过；JUnit 回归 65/65 通过；无阻塞性缺陷；发现 2 项体验/一致性问题待确认 |

> 本报告只对应课程任务中的“功能测试”部分。性能测试已由配套报告《T10 集成测试报告（性能测试部分）》覆盖，本报告不计入性能指标。

---

## 1. 测试依据与范围

依据 T10 集成测试任务要求、项目接口文档与用户故事，选取本组负责的“患者相关 + AI 导诊”子系统作为集成测试对象：

- [T4-1 AI 导诊接口文档](../api/T4-1-ai-triage-api.md)
- 用例覆盖用户故事：患者档案（US02）、多轮症状采集（US03）、真实科室与排班推荐（US04）、Tool Calling 两阶段确认挂号（US05），以及配套的登录态、输入校验和越权防护。
- 前端覆盖患者端 `TriageAgentPanel.vue` 的主诉发送、科室/排班/追问展示、确认挂号、历史会话恢复。

**本轮验证的主链路：**

```text
患者登录（PATIENT, patientId=1）
  → 患者档案/脱敏/乐观锁
  → POST /api/ai/agent/triage/chat（真实模型 + Spring AI Tool Calling）
  → patient-service 预问诊会话落库
  → 追问轮上下文继承
  → 选定真实号源签发 CREATE_REGISTRATION 待办
  → POST /api/ai/agent/triage/confirm（一次性 token + Idempotency-Key）
  → registration-service 真实写入挂号
  → 重放拦截 → 取消挂号并回补号源
  → 刷新后 patient-service 回读会话、推荐结论与挂号关联
```

**不在本轮范围：** 医生/管理员角色的完整导诊与确认链路、真人浏览器 UI 截图走查、并发确认竞争、支付/退费全链路、处方/病历助手；WebRunner 性能测试不在本报告范围，结果见配套性能测试报告。

---

## 2. 测试环境与测试数据

| 项 | 取值 |
| --- | --- |
| 宿主机 | Windows 11，`D:\实训` |
| 后端运行方式 | Docker Compose 全栈（MySQL 8、Redis 7.4、各 Spring Boot 服务），网关健康检查为 200 |
| 相关服务状态 | 测试时 `cloudclinic-ai-service-1`、`cloudclinic-patient-service-1`、`cloudclinic-registration-service-1`、`cloudclinic-catalog-service-1`、`cloudclinic-api-gateway-1`、`cloudclinic-auth-service-1` 均为 healthy |
| 测试账号 | `patient_demo / password`，`activeRole=PATIENT`，`patientId=1` |
| 测试号源 | `scheduleId=1`，内科，王医生，2026-12-26 上午，挂号费 25 元，测试前余号 28 |
| 预问诊会话 | 本次测试新建 `sessionId=1030`、`sessionNo=PCSec2824ece3834659a1c6` |
| 测试挂号 | 本次测试创建 `registrationId=1026`，`registrationNo=REG1c3ddb4db11b4bfb9590`，随后取消 |
| 测试数据清理 | 测试挂号已取消；号源余量按 28→27→28 恢复。待办已被一次性消费。预问诊会话保留用于回读验证。 |

测试账号为项目演示账号；完整姓名、手机号、证件号仅用于测试数据，在报告与证据文件中已脱敏/脱敏化。登录受图形验证码保护，测试前由测试人员获取验证码换取 Token，再注入测试脚本；**脚本与报告中不保存 Token**。

---

## 3. 测试工具与执行方式

### 3.1 接口级集成测试

- 脚本：[`scripts/functional-test-patient-triage.mjs`](../../scripts/functional-test-patient-triage.mjs)
- 运行方式：`PATIENT_TOKEN_FILE=<token文件> node scripts/functional-test-patient-triage.mjs`
- 脚本通过真实网关依次调用认证、患者、目录、AI 导诊、挂号接口，不使用 mock，逐条断言 HTTP 状态、业务码和关键业务字段。
- 证据输出：[`docs/deliverables/evidence/patient-triage-functional-20261226.json`](evidence/patient-triage-functional-20261226.json)
- 关键断言：首轮/追问轮的 `recommendedDepartments`、`toolCalls`；预问诊 `messages`/`triageResult`；确认前无新增挂号；确认后 `registrationId` 与余号变化；重放返回 409；篡改 token 返回 403 且待办不被消费；取消后余号恢复。

### 3.2 前端组件测试

本轮新增并执行患者端导诊面板测试：

- [`frontend/src/components/ai/TriageAgentPanel.test.ts`](../../frontend/src/components/ai/TriageAgentPanel.test.ts)
- 命令：`cd frontend && npm test -- src/components/ai/TriageAgentPanel.test.ts`
- 覆盖：发送主诉后展示推荐科室、排班和追问；追问 chip 只填入引导语、不直接发送；确认挂号时携带 `pendingActionId`/`confirmationToken` 并发出 `registered`；刷新后从预问诊接口恢复消息和推荐科室并同步外层。
- 回归：`cd frontend && npm test`，13 个测试文件、86 个用例全部通过。
- 构建校验：`npm run build`（`vue-tsc -b && vite build`）通过，无类型错误。

### 3.3 JUnit 5 回归测试

仓库已具备患者域与导诊域的 JUnit 5 / Spring Boot 测试资产，本轮在 `maven:3.9.11-eclipse-temurin-17` 容器内以离线模式执行：

- 患者域：`PatientApplicationServiceContractTest`、`PatientLoginApplicationServiceTest`、`PatientMaskedProfileTest`、`PatientProfile` 控制器测试、`PreConsultationApplicationServiceInternalContractTest`、`InternalPatientControllerContractTest` 等，**45/45 通过**。
- 导诊域：`TriageAgentServiceTest`（Spring AI Tool Calling + H2 持久化 + 待办状态机 + 跨用户/篡改/降级分支，12 条）、`TriageAgentSidecarTest`（3 条）、`AiAgentTriageControllerTest`（5 条），**20/20 通过**。
- 合计：**9 个测试类、65 个用例，全部通过，`BUILD SUCCESS`**。完整命令和执行时间见 [`evidence/junit-patient-triage-20261226.json`](evidence/junit-patient-triage-20261226.json)。

这些用例覆盖了本轮接口脚本没有穷举的细分分支：无模型密钥降级、`createRegistration` 仅执行一次、租约/过期路径、不同角色只读约束等。**接口级实测结果以本报告第 4 节的 17 条为准；JUnit 回归结果作为自动化基线记录。**

---

## 4. 功能测试用例与实测结果

### 4.1 患者相关（患者档案、登录态与安全边界）

| 编号 | 测试点 | 操作与输入 | 预期 | 实测结果（结论） |
| --- | --- | --- | --- | --- |
| **PT-F-01** | 患者登录态与身份绑定 | `GET /api/auth/me`，携带患者 Token | 200，`activeRole=PATIENT`，返回有效 `patientId` | 200 SUCCESS；`accountId=100003`、`activeRole=PATIENT`、`patientId=1`；**通过** |
| **PT-F-02** | 患者档案读取与数据一致性 | `GET /api/patient/info`；`GET /api/patient/profile` | 两个接口均成功，`patientId`/`patientNo` 一致，档案状态合法且带版本号 | 200 SUCCESS；`patientNo=P202606170001`、`profileStatus=COMPLETE`、`profileVersion=96`；**通过** |
| **PT-F-03** | 敏感信息脱敏 | `GET /api/patient/profile/masked` | 姓名、手机号、证件号均以最小可用形式脱敏 | 200 SUCCESS；输出 `张**`、`138****0000`、`110101********0007`；**通过** |
| **PT-F-04** | 患者档案更新乐观锁保护 | `PUT /api/patient/profile`，携带旧版本 `expectedProfileVersion=95`，其余字段保持当前值 | 版本冲突返回 409 `STATE_CONFLICT`，档案不被修改 | 409 `STATE_CONFLICT`；重新查询 `profileVersion` 仍为 96，无越界修改；**通过** |
| **PT-F-05** | 未登录访问患者档案 | 不带 Authorization 调用 `GET /api/patient/info` | 401 `AUTH_REQUIRED`，不泄露患者数据 | 401 `AUTH_REQUIRED`；**通过** |

### 4.2 AI 导诊（多轮问诊、真实工具、待办与挂号联动）

| 编号 | 测试点 | 操作与输入 | 预期 | 实测结果（结论） |
| --- | --- | --- | --- | --- |
| **PT-F-06** | 导诊空消息校验 | `POST /api/ai/agent/triage/chat`，`message="   "` | 400 `VALIDATION_FAILED`，不进入模型、不产生会话 | 400 `VALIDATION_FAILED`；**通过** |
| **PT-F-07** | 跨患者参数越权 | 患者 Token 调用 chat，`targetPatientId=101` | 403 `FORBIDDEN`，拒绝替他人发起导诊 | 403 `FORBIDDEN`，消息 `patient can only start triage for self`；**通过** |
| **PT-F-08** | 首轮导诊：症状抽取、科室推荐、真实工具调用 | `message="咳嗽咽痛两天，伴低热37.8℃，无青霉素过敏"`；`chiefComplaint="咳嗽咽痛两天"`；`visitPurpose="首次就诊"` | 200；`scenario=TRIAGE_AGENT`、`stage=TRIAGE_CHAT`；推荐科室非空；`listDepartments` 与排班查询 `success=true`；生成预问诊会话 | 200；`recordId=9340`；`mode=SPRING_AI`；推荐 **呼吸内科 / 耳鼻喉科**；工具链 `listDepartments` + 3 次 `listAvailableDoctorSchedules` 均成功；`sessionId=1030`；**通过** |
| **PT-F-09** | 预问诊会话落库与消息回读 | 以 `sessionId=1030` 调用 `GET /api/patient/pre-consultations/1030` | 会话包含 PATIENT 与 AI 两条消息，`aiRecordId` 对齐 AI 记录，推荐科室已持久化 | 200；`sessionNo=PCSec2824ece3834659a1c6`、`status=TRIAGE_READY`、`messages=2`、`aiRecordId=9340`、`triageResult.departmentName=呼吸内科`；**通过** |
| **PT-F-10** | 多轮追问保留事实且不重复追问 | 携带 `sessionId=1030` 再发 `message="无既往病史，未用药，无接触史"` | 同一会话；主诉/病程/过敏史保留；合并新增既往史/用药；不重复上一轮问题 | 200；`chiefComplaint=咳嗽、咽痛`、`duration=2天`、`allergyHistory=无青霉素过敏`、`medicalHistory=无既往病史`、`medication=未用药`；追问仍为空；消息数 2→4；**通过** |
| **PT-F-11** | 选定真实号源签发一次性待办（未写库） | 读取目录可用号源，选 `scheduleId=1`；发送 `departmentId=1, selectedScheduleId=1` 的 chat | 返回 `pendingAction`（`CREATE_REGISTRATION`、`pendingActionId`、一次性 `confirmationToken`、过期时间、payload 含 scheduleId）；确认前不新增挂号 | 200；`pendingActionId=7fbf7f76-1b32-4a07-a82e-2d3274b85b53`，`expiresAt=2026-12-26T00:25:32.087556404`；挂号数保持 3，未提前写库；**通过** |
| **PT-F-12** | 确认缺少 Idempotency-Key | 携带正确 `pendingActionId`/`confirmationToken` 调用 confirm，不带 `Idempotency-Key` | 400 `VALIDATION_FAILED` | 400 `VALIDATION_FAILED`，消息 `Idempotency-Key is required`；**通过** |
| **PT-F-13** | 篡改确认 token 且不消费待办 | confirm 时把 `confirmationToken` 末尾改为 `-tampered` | 403 `FORBIDDEN`；不产生挂号；待办仍可被正确 token 消费 | 403 `FORBIDDEN`，消息 `confirmationToken mismatch`；无新增挂号；随后 PT-F-14 用原待办成功确认，证明未被消费；**通过** |
| **PT-F-14** | 确认挂号：真实写入 + 工具审计 + 会话绑定 | 正确 `pendingActionId`/`confirmationToken` + 唯一 `Idempotency-Key` | 200；`stage=TRIAGE_CONFIRMED`；返回 `registrationId`/`registrationNo`/`chargeBillId`；`createRegistration` 工具成功；号源扣 1；预问诊会话绑定挂号 | 200；`recordId=9343`；`registrationId=1026`，`registrationNo=REG1c3ddb4db11b4bfb9590`，`status=WAITING_PAYMENT`，`chargeBillId=9228`；号源 28→27；会话 1030 绑定该挂号；**通过** |
| **PT-F-15** | 一次性令牌重放拦截 | 使用已消费的同一组 `pendingActionId`/`confirmationToken` 再次 confirm | 409 `STATE_CONFLICT`；不新增第二条挂号 | 409 `STATE_CONFLICT`，消息 `pending action already consumed`；挂号数保持 4；**通过** |
| **PT-F-16** | 取消挂号并回补号源 | `POST /api/registrations/1026/cancel`，唯一 `Idempotency-Key`，reason=`functional-test cleanup` | 200；挂号状态变为 CANCELLED；号源回补；列表可见已取消记录 | 200；`status=CANCELLED`、`paymentStatus=CANCELLED`；号源恢复到 28；挂号列表显示已取消；**通过** |
| **PT-F-17** | 刷新回读：患者信息关联最新预问诊与挂号 | `GET /api/patient/info`；`GET /api/patient/pre-consultations/1030` | 患者信息能恢复最新会话与挂号关联；会话仍有完整消息与推荐科室 | 200；`recentPreConsultation.sessionId=1030`、`registrationId=1026`；会话 `messages=6`、`status=BOUND_REGISTRATION`、`triageResult.departmentName=呼吸内科`；**通过** |

---

## 5. 前端组件测试结果

新增 `TriageAgentPanel.test.ts` 后，执行 `npm test -- src/components/ai/TriageAgentPanel.test.ts`。该文件共 3 个用例，覆盖以下 4 个行为：

| 测试行为 | 断言要点 | 结果 |
| --- | --- | --- |
| 发送主诉后的导诊展示 | 调用 `triageChat`；渲染推荐科室、排班、提取信息与追问；患者端默认不展示 Tool Calling 轨迹 | 通过 |
| 追问标签行为 | 点击 `.followup-chip` 只把 `关于“问题”：` 填入输入框，不自动发送；`triageChat` 调用次数不变 | 通过 |
| 确认挂号 | 调起确认框；携带 `pendingActionId`/`confirmationToken` 调 `triageConfirm`；展示 `REG...` 与待缴费状态；发出 `registered` | 通过 |
| 刷新恢复 | 从 `patientApi.info` / `preConsultation` 恢复消息与推荐科室，并发出 `triage-updated`（`restored: true`） | 通过 |

全量回归 `npm test`：**13 个测试文件、86 个用例全部通过**。控制台仅出现导航 3D 测试中的 WebGL 环境警告，不影响断言结果。

---

## 6. 结果汇总

| 测试类别 | 用例数 | 通过 | 失败 | 阻塞 | 通过率 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 患者 + AI 导诊接口集成（真实链路） | 17 | 17 | 0 | 0 | 100% |
| TriageAgentPanel 组件测试 | 3 | 3 | 0 | 0 | 100% |
| 前端全量回归 | 86 | 86 | 0 | 0 | 100% |
| JUnit 5 患者 + 导诊回归 | 65 | 65 | 0 | 0 | 100% |

**关键业务证据：**

- 预问诊会话：`sessionId=1030`，`sessionNo=PCSec2824ece3834659a1c6`；`messages=6`，状态 `BOUND_REGISTRATION`。
- 首轮/追问记录：`recordId=9340`（首轮）、`9341`（追问）、`9343`（确认）；模型模式 `SPRING_AI`。
- 工具调用：首轮 `listDepartments` 1 次、`listAvailableDoctorSchedules` 3 次，均 `success=true`；确认阶段 `createRegistration` 1 次，成功。
- 挂号：`registrationId=1026`、`registrationNo=REG1c3ddb4db11b4bfb9590`、`status=WAITING_PAYMENT`、`chargeBillId=9228`。
- 号源：测试前 28，确认后 27，取消后 28；与 `registration-service` 的真实写入和取消一致。
- 安全负向：空消息 400、缺幂等键 400、跨患者 `targetPatientId` 403、篡改 token 403、重放 409，均未产生额外写入。

---

## 7. 缺陷与改进观察

本轮 17 条核心接口用例与 3 条新增前端用例均通过，无阻塞性缺陷。测试过程中记录到 2 项非阻塞的一致性问题，建议在提交最终报告前与组内确认：

| 编号 | 级别 | 现象与证据 | 影响 | 建议处理 |
| --- | --- | --- | --- | --- |
| **R-01** | 中 | 追问轮（`recordId=9341`，`sessionId=1030`）的 `structuredData.availableSchedules=[]`，但 `reply` 仍提示“内科有可预约号源（王医生…）”。首轮 `recordId=9340` 的 `availableSchedules` 则包含 7 条内科号源。 | 患者端若只在追问轮后的号源卡片中选择，会看不到可点的排班；与回复文案不一致。 | 在追问轮复用/重新查询可用号源，或在回复中仅引用本轮确有结构化号源的科室。 |
| **R-02** | 低 | 取消测试挂号 `1026` 后，`patient/info` 的最近预问诊仍指向 `1030`，预问诊状态仍为 `BOUND_REGISTRATION` 且 `registrationId=1026`（PT-F-17）。 | 刷新后页面可能继续展示已取消的挂号关联，状态语义容易混淆。 | 明确产品口径：取消后回退预问诊状态，或在前端将状态显式标注为“挂号已取消/可重新挂号”。 |

> 说明：R-01 不影响 PT-F-10 的“上下文继承/不重复追问”验收点，R-02 不影响挂号取消本身；两项均不影响“两阶段确认→真实挂号→重放拦截”的主链路。但若小组要在最终演示中展示追问后的可挂号排班，建议优先处理 R-01。

---

## 8. 测试结论

1. **功能主链路通过**：患者身份与档案读取、敏感信息脱敏、未登录/越权拦截、预问诊会话落库、AI 导诊首轮推荐与 Tool Calling、多轮上下文继承、一次性待办、确认挂号真实写入、重放拦截、取消与号源回补，共 17 条接口级集成用例全部通过。
2. **患者端交互通过**：新增的 `TriageAgentPanel` 组件测试 3/3 通过，前端全量回归 86/86 通过，覆盖了主诉发送、推荐展示、追问引导、确认挂号和刷新恢复。
3. **JUnit 回归通过**：患者域与导诊域 9 个测试类共 65/65 通过（患者 45、导诊 20），覆盖降级、令牌篡改、跨用户消费、租约和 Tool Calling 细分分支。
4. **无阻塞性缺陷**：本轮未发现阻断导诊挂号主流程的问题；记录 2 项非阻塞一致性/语义问题（R-01、R-02），需明确后修复或确认。
5. **覆盖边界**：本轮以患者角色为主，尚未实测医生/管理员发起的待办、并发确认竞争、15 分钟令牌过期路径、真实浏览器 UI 截图与跨浏览器验证；这些将在后续补充回归或演示前检查。
6. **下一步**：处理 R-01/R-02（如确认需要）→ 在现有 WebRunner 性能结果（患者读链路 10/30/50 VU、AI 导诊 2/5/10 VU）基础上，补充 100 VU（需升级 WebRunner 授权）、长稳、多账号和 DEGRADED 模式；详见配套性能测试报告。

---

## 9. 复现命令

```powershell
# 1. 前端：新增导诊组件测试（3 条）
cd D:\实训\frontend
npm test -- src/components/ai/TriageAgentPanel.test.ts

# 2. 前端：全量回归（86 条）
npm test

# 3. 接口级功能集成测试（17 条）
#   登录受图形验证码保护，请先登录取得 accessToken；不要把 Token 提交进仓库。
cd D:\实训
$env:PATIENT_TOKEN_FILE = "patient-token.txt"
node scripts/functional-test-patient-triage.mjs `
  --out docs/deliverables/evidence/patient-triage-functional-20261226.json

# 4. JUnit 5：患者域 + AI 导诊域回归（本轮在 Maven 容器内离线执行）
docker run --rm -v "D:\实训\backend-services:/workspace" `
  -v "C:\Users\小明\.m2:/root/.m2" -w /workspace `
  maven:3.9.11-eclipse-temurin-17 `
  mvn -o -pl patient-service,ai-service -am `
  "-Dtest=PatientApplicationServiceContractTest,PatientLoginApplicationServiceTest,PatientMaskedProfileTest,PreConsultationApplicationServiceInternalContractTest,InternalPatientControllerContractTest,PatientMaskedProfileControllerTest,TriageAgentServiceTest,TriageAgentSidecarTest,AiAgentTriageControllerTest" `
  -DfailIfNoTests=false test
```

依赖环境：后端 Docker Compose 全栈已启动，`http://127.0.0.1:8080/actuator/health` 返回 200，AI 服务可用（本轮为 `SPRING_AI` 模式）。

---

## 10. 附件

- 完整接口证据（已脱敏）：[`evidence/patient-triage-functional-20261226.json`](evidence/patient-triage-functional-20261226.json)
- 配套性能测试报告：[`T10-患者与AI导诊-性能测试报告.docx`](T10-患者与AI导诊-性能测试报告.docx)
- JUnit 执行证据：[`evidence/junit-patient-triage-20261226.json`](evidence/junit-patient-triage-20261226.json)
- 测试脚本：[`scripts/functional-test-patient-triage.mjs`](../../scripts/functional-test-patient-triage.mjs)
- 前端测试：[`frontend/src/components/ai/TriageAgentPanel.test.ts`](../../frontend/src/components/ai/TriageAgentPanel.test.ts)
- 接口文档：[`docs/api/T4-1-ai-triage-api.md`](../api/T4-1-ai-triage-api.md)
