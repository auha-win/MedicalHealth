#!/usr/bin/env node
/**
 * 患者相关 + AI 导诊 功能集成测试（真实网关 / 真实数据库 / 真实 AI 服务）。
 *
 * 覆盖：
 *   - 患者登录态、档案、脱敏、乐观锁、鉴权边界；
 *   - T4-1 导诊多轮对话、科室推荐、真实号源、预问诊落库；
 *   - 两阶段 pendingAction 签发、token 校验、Idempotency-Key；
 *   - 确认挂号真实写入、一次性令牌重放拦截、取消挂号与号源回补。
 *
 * 运行前需先完成患者登录（登录受图形验证码保护，不在脚本里绕过）：
 *   PATIENT_TOKEN=<accessToken> node scripts/functional-test-patient-triage.mjs
 * 也可以把 token 放在文件里：
 *   PATIENT_TOKEN_FILE=.audit/patient-token.txt node scripts/functional-test-patient-triage.mjs
 *
 * 可选环境变量：
 *   BASE_URL=http://127.0.0.1:8080
 *   AI_MODE=SPRING_AI           断言导诊返回的 mode（不传则只校验 SPRING_AI/DEGRADED）
 *
 * 本脚本会创建一条真实挂号，然后通过业务接口取消它；不会删除预问诊会话。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE_URL = (process.env.BASE_URL || "http://127.0.0.1:8080").replace(/\/$/, "");
const EXPECTED_AI_MODE = process.env.AI_MODE || "";
const RUN_ID = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);

function option(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const token =
  process.env.PATIENT_TOKEN?.trim() ||
  (process.env.PATIENT_TOKEN_FILE
    ? readFileSync(resolve(ROOT, process.env.PATIENT_TOKEN_FILE), "utf8").trim()
    : "");

if (!token) {
  console.error("缺少患者 Token。请先登录并设置 PATIENT_TOKEN 或 PATIENT_TOKEN_FILE。");
  process.exit(2);
}

const outPath = resolve(ROOT, option("--out", `docs/deliverables/evidence/patient-triage-functional-${RUN_ID}.json`));
const results = [];
const state = { baseUrl: BASE_URL, runId: RUN_ID, startedAt: new Date().toISOString() };
/** 一次性确认令牌只保存在进程内存中，不写入证据文件。 */
let confirmationToken = "";

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function text(value, fallback = "") {
  return value === null || value === undefined ? fallback : String(value);
}

async function api(method, path, { body, auth = true, idem, headers = {}, timeoutMs = 120000 } = {}) {
  const requestHeaders = { Accept: "application/json", ...headers };
  if (auth) requestHeaders.Authorization = `Bearer ${token}`;
  if (idem) requestHeaders["Idempotency-Key"] = idem;
  if (body !== undefined) requestHeaders["Content-Type"] = "application/json";
  const response = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const raw = await response.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    // 保留原始文本，便于失败时定位网关/代理返回的 HTML 或空响应。
  }
  return { status: response.status, json, raw };
}

function successCode(response) {
  return response.json?.code === "SUCCESS";
}

function redactForEvidence(value) {
  if (Array.isArray(value)) return value.map(redactForEvidence);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const normalized = key.toLowerCase();
      if (/(token|password|secret|authorization)/.test(normalized)) return [key, "***"];
      if (["phone", "iddocumentno", "realname"].includes(normalized) && typeof item === "string") {
        return [key, "***"];
      }
      return [key, redactForEvidence(item)];
    })
  );
}

async function runCase(id, title, fn) {
  const started = Date.now();
  try {
    const detail = await fn();
    results.push({ id, title, status: "PASS", durationMs: Date.now() - started, detail });
    console.log(`PASS  ${id}  ${title}\n      ${detail}`);
  } catch (error) {
    results.push({ id, title, status: "FAIL", durationMs: Date.now() - started, detail: error?.message || String(error) });
    console.error(`FAIL  ${id}  ${title}\n      ${error?.message || error}`);
  }
}

async function waitFor(check, label, timeoutMs = 15000, intervalMs = 500) {
  const until = Date.now() + timeoutMs;
  let last;
  while (Date.now() < until) {
    last = await check();
    if (last === true) return true;
    await new Promise((done) => setTimeout(done, intervalMs));
  }
  throw new Error(`等待超时：${label}`);
}

async function getSchedule(scheduleId) {
  const response = await api("GET", "/api/catalog/schedules/available");
  assert(response.status === 200 && successCode(response), `读取排班失败 HTTP ${response.status}`);
  return response.json.data.find((item) => Number(item.scheduleId) === Number(scheduleId));
}

async function getRegistrations() {
  const response = await api("GET", "/api/registrations");
  assert(response.status === 200 && successCode(response), `读取挂号列表失败 HTTP ${response.status}`);
  return response.json.data;
}

// ---------------------------------------------------------------- 患者域
await runCase("PT-F-01", "患者统一登录态与身份绑定", async () => {
  const response = await api("GET", "/api/auth/me");
  assert(response.status === 200 && successCode(response), `HTTP ${response.status} code=${response.json?.code}`);
  const me = response.json.data;
  assert(me.activeRole === "PATIENT", `activeRole=${me.activeRole}`);
  assert(Number.isInteger(Number(me.patientId)) && Number(me.patientId) > 0, "缺少 patientId");
  state.me = me;
  state.patientId = Number(me.patientId);
  return `accountId=${me.accountId}，activeRole=PATIENT，patientId=${me.patientId}`;
});

await runCase("PT-F-02", "患者档案读取与数据一致性", async () => {
  const info = await api("GET", "/api/patient/info");
  const profile = await api("GET", "/api/patient/profile");
  assert(info.status === 200 && successCode(info), `info HTTP ${info.status}`);
  assert(profile.status === 200 && successCode(profile), `profile HTTP ${profile.status}`);
  const i = info.json.data;
  const p = profile.json.data;
  assert(Number(i.patientId) === state.patientId && Number(p.patientId) === state.patientId, "patientId 不一致");
  assert(i.patientNo === p.patientNo, "patientNo 不一致");
  assert(["COMPLETE", "INCOMPLETE"].includes(i.profileStatus), `profileStatus=${i.profileStatus}`);
  assert(Number.isInteger(Number(p.profileVersion)), "缺少 profileVersion");
  state.profile = p;
  return `patientNo=${i.patientNo}，profileStatus=${i.profileStatus}，profileVersion=${p.profileVersion}`;
});

await runCase("PT-F-03", "敏感信息脱敏返回", async () => {
  const response = await api("GET", "/api/patient/profile/masked");
  assert(response.status === 200 && successCode(response), `HTTP ${response.status}`);
  const masked = response.json.data;
  assert(masked.maskedName && masked.maskedName.includes("*"), `maskedName=${masked.maskedName}`);
  assert(/^\d{3}\*{4}\d{4}$/.test(text(masked.maskedPhone)), `maskedPhone=${masked.maskedPhone}`);
  assert(masked.maskedIdDocumentNo?.includes("*"), "证件号未脱敏");
  state.masked = masked;
  return `姓名=${masked.maskedName}，手机=${masked.maskedPhone}，证件号=${masked.maskedIdDocumentNo}`;
});

await runCase("PT-F-04", "患者档案更新乐观锁冲突保护", async () => {
  const p = state.profile;
  const staleVersion = Math.max(0, Number(p.profileVersion) - 1);
  const response = await api("PUT", "/api/patient/profile", {
    body: {
      realName: p.realName,
      gender: p.gender,
      birthDate: p.birthDate,
      phone: p.phone,
      idDocumentType: p.idDocumentType,
      idDocumentNo: p.idDocumentNo,
      expectedProfileVersion: staleVersion
    }
  });
  assert(response.status === 409, `期望 409，实际 HTTP ${response.status} code=${response.json?.code}`);
  assert(response.json?.code === "STATE_CONFLICT", `code=${response.json?.code}`);
  const reread = await api("GET", "/api/patient/profile");
  assert(Number(reread.json?.data?.profileVersion) === Number(p.profileVersion), "冲突请求不应修改档案版本");
  return `旧版本 ${staleVersion} 被拒绝（HTTP 409 STATE_CONFLICT），档案版本保持 ${p.profileVersion}`;
});

await runCase("PT-F-05", "未登录访问患者档案被拦截", async () => {
  const response = await api("GET", "/api/patient/info", { auth: false });
  assert(response.status === 401, `期望 401，实际 HTTP ${response.status}`);
  assert(response.json?.code === "AUTH_REQUIRED", `code=${response.json?.code}`);
  return `HTTP 401，code=AUTH_REQUIRED`;
});

// ---------------------------------------------------------------- AI 导诊
state.firstMessage = "咳嗽咽痛两天，伴低热37.8℃，无青霉素过敏";
await runCase("PT-F-06", "导诊空消息输入校验", async () => {
  const response = await api("POST", "/api/ai/agent/triage/chat", { body: { message: "   " } });
  assert(response.status === 400, `期望 400，实际 HTTP ${response.status}`);
  assert(response.json?.code === "VALIDATION_FAILED", `code=${response.json?.code}`);
  return `HTTP 400，code=VALIDATION_FAILED`;
});

await runCase("PT-F-07", "患者伪造 targetPatientId 越权被拒绝", async () => {
  const response = await api("POST", "/api/ai/agent/triage/chat", {
    body: { message: "咳嗽两天", targetPatientId: state.patientId + 100 }
  });
  assert(response.status === 403, `期望 403，实际 HTTP ${response.status} code=${response.json?.code}`);
  assert(response.json?.code === "FORBIDDEN", `code=${response.json?.code}`);
  return `HTTP 403，code=FORBIDDEN，message=${response.json?.message}`;
});

await runCase("PT-F-08", "首轮导诊：症状抽取、科室推荐与真实工具调用", async () => {
  const response = await api("POST", "/api/ai/agent/triage/chat", {
    body: {
      message: state.firstMessage,
      chiefComplaint: "咳嗽咽痛两天",
      visitPurpose: "首次就诊"
    }
  });
  assert(response.status === 200 && successCode(response), `HTTP ${response.status} code=${response.json?.code} ${response.json?.message}`);
  const data = response.json.data;
  assert(data.scenario === "TRIAGE_AGENT", `scenario=${data.scenario}`);
  assert(data.stage === "TRIAGE_CHAT", `stage=${data.stage}`);
  assert(["SPRING_AI", "DEGRADED"].includes(data.mode), `mode=${data.mode}`);
  if (EXPECTED_AI_MODE) assert(data.mode === EXPECTED_AI_MODE, `mode=${data.mode}，期望 ${EXPECTED_AI_MODE}`);
  const departments = data.structuredData?.recommendedDepartments;
  assert(Array.isArray(departments) && departments.length > 0, "recommendedDepartments 为空");
  assert(String(departments[0].departmentName || departments[0].name || "").trim(), "推荐科室缺少名称");
  assert(Number(departments[0].departmentId || departments[0].id) > 0, "推荐科室缺少 catalog departmentId");
  const extracted = data.structuredData?.extractedInfo;
  assert(extracted && typeof extracted === "object" && Object.keys(extracted).length > 0, "extractedInfo 为空");
  const trace = (data.toolCalls || []).find((item) => item.toolName === "listDepartments");
  assert(trace?.success === true, "缺少成功的 listDepartments 工具调用");
  assert(Array.isArray(data.toolCalls) && data.toolCalls.some((item) => item.toolName === "listAvailableDoctorSchedules" && item.success), "缺少成功的排班查询工具调用");
  assert(Number(data.structuredData?.preConsultationSessionId) > 0, "未创建预问诊会话");
  state.chat1 = data;
  state.sessionId = Number(data.structuredData.preConsultationSessionId);
  state.aiMode = data.mode;
  state.firstFollowUps = Array.isArray(data.structuredData.followUpQuestions)
    ? data.structuredData.followUpQuestions
    : [];
  return `recordId=${data.recordId}，mode=${data.mode}，科室=${departments.map((d) => d.departmentName || d.name).join("/")}，` +
    `toolCalls=${(data.toolCalls || []).map((item) => item.toolName).join(",")}，sessionId=${state.sessionId}`;
});

await runCase("PT-F-09", "预问诊会话落库与 AI/患者消息回读", async () => {
  const response = await api("GET", `/api/patient/pre-consultations/${state.sessionId}`);
  assert(response.status === 200 && successCode(response), `HTTP ${response.status}`);
  const session = response.json.data;
  assert(Number(session.sessionId) === state.sessionId, `sessionId=${session.sessionId}`);
  const messages = Array.isArray(session.messages) ? session.messages : [];
  assert(messages.some((item) => item.role === "PATIENT") && messages.some((item) => item.role === "AI"), "会话消息未包含患者与 AI 两方");
  assert(String(session.aiRecordId) === String(state.chat1.recordId), `aiRecordId=${session.aiRecordId}，recordId=${state.chat1.recordId}`);
  assert(session.triageResult?.departmentName || session.recommendedDepartmentName, "会话未保存推荐科室");
  state.sessionAfterFirst = session;
  return `sessionNo=${session.sessionNo}，status=${session.status}，messages=${messages.length}，` +
    `aiRecordId=${session.aiRecordId}，triageDepartment=${session.triageResult?.departmentName || session.recommendedDepartmentName}`;
});

await runCase("PT-F-10", "多轮追问保留已提取事实并避免重复追问", async () => {
  const response = await api("POST", "/api/ai/agent/triage/chat", {
    body: {
      sessionId: state.sessionId,
      message: "无既往病史，未用药，无接触史"
    }
  });
  assert(response.status === 200 && successCode(response), `HTTP ${response.status} code=${response.json?.code} ${response.json?.message}`);
  const data = response.json.data;
  assert(Number(data.structuredData?.preConsultationSessionId) === state.sessionId, "追问轮切换了会话");
  const extracted = data.structuredData?.extractedInfo || {};
  const json = JSON.stringify(extracted);
  assert(String(extracted.chiefComplaint || "").includes("咳嗽") && String(extracted.chiefComplaint || "").includes("咽痛"), `主诉丢失：${text(extracted.chiefComplaint)}`);
  assert(/(2|两)\s*天/.test(String(extracted.duration || "")), `病程丢失：${text(extracted.duration)}`);
  assert(json.includes("青霉素") || /过敏/.test(json), `过敏史丢失：${text(extracted.allergyHistory)}`);
  const followUps = Array.isArray(data.structuredData?.followUpQuestions) ? data.structuredData.followUpQuestions : [];
  const repeated = followUps.filter((question) => state.firstFollowUps.includes(question));
  assert(repeated.length === 0, `重复追问：${repeated.join("；")}`);
  const sessionResponse = await api("GET", `/api/patient/pre-consultations/${state.sessionId}`);
  const messageCount = Array.isArray(sessionResponse.json?.data?.messages) ? sessionResponse.json.data.messages.length : 0;
  assert(messageCount >= 4, `追问后消息数=${messageCount}`);
  state.chat2 = data;
  return `chiefComplaint=${text(extracted.chiefComplaint)}，duration=${text(extracted.duration)}，` +
    `medicalHistory=${text(extracted.medicalHistory)}，allergyHistory=${text(extracted.allergyHistory)}，消息数=${messageCount}`;
});

await runCase("PT-F-11", "选择真实号源签发一次性挂号待办（尚未写库）", async () => {
  const schedules = await api("GET", "/api/catalog/schedules/available");
  assert(schedules.status === 200 && successCode(schedules), `catalog HTTP ${schedules.status}`);
  const schedule = schedules.json.data.find((item) => Number(item.remainingQuota) > 0 && item.status === "OPEN");
  assert(schedule, "没有可挂号排班");
  state.schedule = schedule;
  state.quotaBefore = Number(schedule.remainingQuota);
  state.registrationIdsBeforePending = (await getRegistrations()).map((item) => Number(item.id));
  const response = await api("POST", "/api/ai/agent/triage/chat", {
    body: {
      sessionId: state.sessionId,
      departmentId: Number(schedule.departmentId),
      selectedScheduleId: Number(schedule.scheduleId),
      message: `我选择${schedule.doctorName} ${schedule.scheduleDate} ${schedule.timeSlot}的号源，请帮我确认挂号`
    }
  });
  assert(response.status === 200 && successCode(response), `HTTP ${response.status} code=${response.json?.code} ${response.json?.message}`);
  const data = response.json.data;
  const pending = data.pendingAction;
  assert(pending?.pendingActionId && pending?.confirmationToken, "未签发 pendingAction");
  assert(pending.actionType === "CREATE_REGISTRATION", `actionType=${pending.actionType}`);
  assert(pending.expiresAt, "pendingAction 缺少 expiresAt");
  assert(String(pending.payloadSummary).includes(`scheduleId=${schedule.scheduleId}`), `payloadSummary=${pending.payloadSummary}`);
  const after = await getRegistrations();
  const newIds = after.map((item) => Number(item.id)).filter((id) => !state.registrationIdsBeforePending.includes(id));
  assert(newIds.length === 0, `待办阶段不应写库，却产生 registrationId=${newIds.join(",")}`);
  confirmationToken = pending.confirmationToken;
  state.pending = {
    pendingActionId: pending.pendingActionId,
    actionType: pending.actionType,
    expiresAt: pending.expiresAt,
    payloadSummary: pending.payloadSummary
  };
  return `pendingActionId=${pending.pendingActionId}，actionType=${pending.actionType}，scheduleId=${schedule.scheduleId}，` +
    `expiresAt=${pending.expiresAt}，待确认前挂号数=${after.length}`;
});

await runCase("PT-F-12", "确认接口缺少 Idempotency-Key 返回 400", async () => {
  const response = await api("POST", "/api/ai/agent/triage/confirm", {
    body: { pendingActionId: state.pending.pendingActionId, confirmationToken }
  });
  assert(response.status === 400, `期望 400，实际 HTTP ${response.status}`);
  assert(response.json?.code === "VALIDATION_FAILED", `code=${response.json?.code}`);
  return `HTTP 400，code=VALIDATION_FAILED，message=${response.json?.message}`;
});

await runCase("PT-F-13", "篡改 confirmationToken 被拒绝且不消费待办", async () => {
  const response = await api("POST", "/api/ai/agent/triage/confirm", {
    idem: `fn-test-tamper-${RUN_ID}`,
    body: { pendingActionId: state.pending.pendingActionId, confirmationToken: `${confirmationToken}-tampered` }
  });
  assert(response.status === 403, `期望 403，实际 HTTP ${response.status} code=${response.json?.code}`);
  assert(response.json?.code === "FORBIDDEN", `code=${response.json?.code}`);
  const after = await getRegistrations();
  const newIds = after.map((item) => Number(item.id)).filter((id) => !state.registrationIdsBeforePending.includes(id));
  assert(newIds.length === 0, `篡改请求不应产生挂号，却出现 registrationId=${newIds.join(",")}`);
  return `HTTP 403，code=FORBIDDEN，message=${response.json?.message}，待办未被消费（无新增挂号）`;
});

await runCase("PT-F-14", "确认挂号真实写入、工具审计与预问诊绑定", async () => {
  state.quotaBeforeConfirm = Number((await getSchedule(state.schedule.scheduleId))?.remainingQuota);
  const response = await api("POST", "/api/ai/agent/triage/confirm", {
    idem: `fn-test-confirm-${RUN_ID}`,
    body: { pendingActionId: state.pending.pendingActionId, confirmationToken }
  });
  assert(response.status === 200 && successCode(response), `HTTP ${response.status} code=${response.json?.code} ${response.json?.message}`);
  const data = response.json.data;
  assert(data.stage === "TRIAGE_CONFIRMED", `stage=${data.stage}`);
  assert(data.pendingAction === null, "确认成功后 pendingAction 应为 null");
  const result = data.structuredData || {};
  assert(Number(result.registrationId) > 0, "缺少 registrationId");
  assert(/^REG/.test(String(result.registrationNo || "")), `registrationNo=${result.registrationNo}`);
  assert(["WAITING_PAYMENT", "WAITING"].includes(result.status), `status=${result.status}`);
  const createTrace = (data.toolCalls || []).find((item) => item.toolName === "createRegistration");
  assert(createTrace?.success === true, "缺少成功的 createRegistration 工具审计");
  state.confirm = data;
  state.registration = result;
  const registrations = await getRegistrations();
  const created = registrations.find((item) => Number(item.id) === Number(result.registrationId));
  assert(created, "挂号列表未返回新建挂号");
  assert(created.status !== "CANCELLED", "新建挂号状态异常");
  await waitFor(async () => {
    const schedule = await getSchedule(state.schedule.scheduleId);
    return Number(schedule?.remainingQuota) === state.quotaBeforeConfirm - 1;
  }, "确认后号源扣减 1");
  const session = await api("GET", `/api/patient/pre-consultations/${state.sessionId}`);
  assert(Number(session.json?.data?.registrationId) === Number(result.registrationId), "预问诊会话未绑定新挂号");
  assert(session.json?.data?.status === "BOUND_REGISTRATION", `session.status=${session.json?.data?.status}`);
  return `recordId=${data.recordId}，registrationId=${result.registrationId}，registrationNo=${result.registrationNo}，` +
    `status=${result.status}，chargeBillId=${result.chargeBillId}，quota=${state.quotaBeforeConfirm}→${state.quotaBeforeConfirm - 1}，` +
    `session=${state.sessionId}`;
});

await runCase("PT-F-15", "一次性令牌重放挂号确认返回 409", async () => {
  const before = (await getRegistrations()).length;
  const response = await api("POST", "/api/ai/agent/triage/confirm", {
    idem: `fn-test-replay-${RUN_ID}`,
    body: { pendingActionId: state.pending.pendingActionId, confirmationToken }
  });
  assert(response.status === 409, `期望 409，实际 HTTP ${response.status} code=${response.json?.code}`);
  assert(response.json?.code === "STATE_CONFLICT", `code=${response.json?.code}`);
  const after = (await getRegistrations()).length;
  assert(after === before, `重放后挂号数变化 ${before}→${after}`);
  return `HTTP 409，code=STATE_CONFLICT，message=${response.json?.message}，挂号数保持 ${after}`;
});

await runCase("PT-F-16", "取消挂号并回补号源", async () => {
  const response = await api("POST", `/api/registrations/${state.registration.registrationId}/cancel`, {
    idem: `fn-test-cancel-${RUN_ID}`,
    body: { reason: "functional-test cleanup" }
  });
  assert(response.status === 200 && successCode(response), `HTTP ${response.status} code=${response.json?.code} ${response.json?.message}`);
  const registration = response.json.data;
  assert(registration.status === "CANCELLED", `status=${registration.status}`);
  assert(Number(registration.id) === Number(state.registration.registrationId), "取消的挂号 ID 不一致");
  await waitFor(async () => {
    const schedule = await getSchedule(state.schedule.scheduleId);
    return Number(schedule?.remainingQuota) === state.quotaBefore;
  }, "取消后号源回补");
  const list = await getRegistrations();
  assert(list.some((item) => Number(item.id) === Number(state.registration.registrationId) && item.status === "CANCELLED"), "挂号列表未显示已取消");
  state.cancel = registration;
  return `registrationId=${registration.id}，status=CANCELLED，quota 回补至 ${state.quotaBefore}`;
});

await runCase("PT-F-17", "刷新回读：患者信息关联最新预问诊与挂号", async () => {
  const info = await api("GET", "/api/patient/info");
  assert(info.status === 200 && successCode(info), `HTTP ${info.status}`);
  const hint = info.json.data.recentPreConsultation;
  assert(Number(hint?.sessionId) === state.sessionId, `recentPreConsultation.sessionId=${hint?.sessionId}，期望 ${state.sessionId}`);
  assert(Number(hint?.registrationId) === Number(state.registration.registrationId), `hint.registrationId=${hint?.registrationId}`);
  const session = await api("GET", `/api/patient/pre-consultations/${state.sessionId}`);
  assert(session.status === 200 && successCode(session), `session HTTP ${session.status}`);
  assert(Array.isArray(session.json.data.messages) && session.json.data.messages.length >= 4, "会话消息不足");
  assert(session.json.data.triageResult?.departmentName || session.json.data.recommendedDepartmentName, "会话缺少推荐科室");
  return `recentSession=${hint.sessionId}，registrationId=${hint.registrationId}，messages=${session.json.data.messages.length}，` +
    `status=${session.json.data.status}，department=${session.json.data.triageResult?.departmentName || session.json.data.recommendedDepartmentName}`;
});

state.finishedAt = new Date().toISOString();
const passed = results.filter((item) => item.status === "PASS").length;
const failed = results.length - passed;
const report = redactForEvidence({
  ...state,
  tests: results,
  summary: { total: results.length, passed, failed }
});
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
console.log(`\n结果：${passed}/${results.length} 通过，${failed} 失败`);
console.log(`证据：${outPath}`);
process.exitCode = failed ? 1 : 0;
