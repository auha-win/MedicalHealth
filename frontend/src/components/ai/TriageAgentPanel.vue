<template>
  <section class="agent-panel triage-agent-panel">
    <div class="agent-head">
      <div class="agent-title-row">
        <h3>AI 智能导诊助手</h3>
        <el-tag size="small" type="primary" effect="light">多轮问诊 · 智能推荐挂号</el-tag>
      </div>
      <el-button class="new-consult-btn" size="small" plain :disabled="loading" @click="resetConversation">
        开启新问诊
      </el-button>
      <p class="agent-sub">
        智能收集您的症状与既往史，自动匹配对症科室与出诊排班，经您确认后一键完成预约挂号。
      </p>
    </div>

    <div class="chat-history">
      <div v-if="!messages.length" class="chat-empty">
        请描述您目前最主要的不适症状、持续时间或既往病史（例如：“咳嗽咽痛两天，伴低热 37.8℃，无青霉素过敏”）。
      </div>
      <div v-for="(msg, idx) in messages" :key="idx" class="chat-bubble" :class="msg.role">
        <div class="bubble-meta">
          <strong>{{ msg.role === "user" ? "患者" : "AI 导诊助手" }}</strong>
          <span v-if="msg.stage" class="stage-chip">{{ stageLabel(msg.stage) }}</span>
        </div>
        <div v-if="msg.role === 'assistant'" class="bubble-text bubble-markdown" v-html="renderMarkdown(msg.text)"></div>
        <div v-else class="bubble-text">{{ msg.text }}</div>
      </div>
    </div>

    <div v-if="followUpQuestions.length" class="followup-row">
      <span class="followup-label">AI 建议补充：</span>
      <el-tag
        v-for="(q, idx) in followUpQuestions"
        :key="idx"
        size="small"
        effect="plain"
        class="followup-chip"
        @click="applyQuickQuestion(q)"
      >
        {{ q }}
      </el-tag>
    </div>

    <div class="chat-input-box">
      <el-input
        v-model="inputMessage"
        type="textarea"
        :rows="2"
        maxlength="2000"
        show-word-limit
        placeholder="输入您的症状、持续时间、过敏史或回复 AI 的追问..."
        @keydown.ctrl.enter.prevent="sendChat()"
      />
      <div class="chat-input-actions">
        <el-input
          v-model="medicalHistory"
          size="small"
          clearable
          placeholder="可选：补充过敏史 / 既往病史"
          style="max-width: 280px"
        />
        <el-button type="primary" :loading="loading" :disabled="!inputMessage.trim()" @click="sendChat()">
          发送问诊
        </el-button>
      </div>
    </div>

    <div v-if="extractedEntries.length" class="info-strip">
      <strong>已提取关键信息：</strong>
      <el-tag v-for="entry in extractedEntries" :key="entry.label" size="small" effect="plain">
        {{ entry.label }}：{{ entry.value }}
      </el-tag>
    </div>

    <div v-if="recommendedDepartments.length" class="section-block">
      <div class="section-label">AI 推荐科室</div>
      <div class="dept-list">
        <el-tag
          v-for="dept in recommendedDepartments"
          :key="dept.departmentId || dept.name"
          type="success"
          effect="light"
          size="default"
        >
          {{ dept.departmentName || dept.name }}
          <span v-if="dept.reason"> · {{ dept.reason }}</span>
        </el-tag>
      </div>
    </div>

    <div v-if="availableSchedules.length" class="section-block">
      <div class="section-label">出诊医生与可挂号排班（点击选择号源）</div>
      <div class="schedule-grid">
        <div
          v-for="s in availableSchedules"
          :key="s.scheduleId || s.id"
          class="schedule-card"
          :class="{ active: selectedScheduleId === (s.scheduleId || s.id) }"
          @click="chooseSchedule(s)"
        >
          <div class="schedule-top">
            <strong>{{ s.doctorName || "出诊医生" }}</strong>
            <el-tag size="small" type="info">{{ s.departmentName || "推荐科室" }}</el-tag>
          </div>
          <div class="schedule-meta">
            <span>{{ s.scheduleDate || "-" }} {{ formatSlot(s.timeSlot) }}</span>
            <span>余号 {{ s.remainingQuota ?? "-" }}</span>
          </div>
          <div class="schedule-bottom">
            <span class="fee">挂号费 ¥{{ Number(s.registrationFee ?? 0).toFixed(2) }}</span>
            <el-button size="small" type="primary" link :loading="loading && selectedScheduleId === (s.scheduleId || s.id)">
              选择此号源 →
            </el-button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="pendingAction" class="confirm-banner">
      <div class="confirm-info">
        <div class="confirm-title">待确认挂号信息</div>
        <div v-if="pendingRegistration" class="confirm-grid">
          <div class="confirm-item">
            <span class="confirm-label">就诊科室</span>
            <span class="confirm-value">{{ pendingRegistration.department }}</span>
          </div>
          <div class="confirm-item">
            <span class="confirm-label">出诊医生</span>
            <span class="confirm-value">{{ pendingRegistration.doctor }}</span>
          </div>
          <div class="confirm-item">
            <span class="confirm-label">就诊日期</span>
            <span class="confirm-value">{{ pendingRegistration.date }}</span>
          </div>
          <div class="confirm-item">
            <span class="confirm-label">出诊时段</span>
            <span class="confirm-value">{{ pendingRegistration.timeSlot }}</span>
          </div>
          <div class="confirm-item">
            <span class="confirm-label">挂号费</span>
            <span class="confirm-value confirm-fee">{{ pendingRegistration.fee }}</span>
          </div>
        </div>
        <p v-else class="confirm-desc">号源信息已失效，请重新选择排班后再提交。</p>
        <p class="confirm-hint">提交后挂号单为待缴费状态，请在“缴费”中完成支付以生成候诊序号。</p>
      </div>
      <el-button type="success" :loading="confirming" :disabled="!pendingRegistration" @click="confirmRegistration">
        确认并提交挂号
      </el-button>
    </div>

    <el-alert
      v-if="registrationResult"
      type="success"
      show-icon
      :closable="false"
      class="result-alert"
      :title="`预约挂号成功！挂号单号：${registrationResult.registrationNo || '-'}，状态：${registrationResult.status === 'PAID' ? '已缴费' : '待缴费'}，挂号费 ¥${Number(registrationResult.registrationFee ?? 0).toFixed(2)}`"
      description="挂号后请前往“缴费”或“挂号”标签完成支付，支付完成后系统将自动签发候诊队列号。"
    />

    <AiToolTracePanel
      v-if="showTrace"
      :tool-calls="lastToolCalls"
      :mode="lastMode"
      :record-id="lastRecordId"
      :default-expanded="lastToolCalls.length > 0"
    />
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ElMessage, ElMessageBox } from "element-plus";
import { aiAgentApi, patientApi } from "../../api/services";
import type { AiAgentResponse, AiPendingActionView, ToolCallTrace } from "../../types";
import AiToolTracePanel from "../common/AiToolTracePanel.vue";

const props = defineProps<{
  token?: string;
  /** 仅用于开发/演示排查，患者端默认不展示 Tool Calling 执行轨迹。 */
  showTrace?: boolean;
}>();

const emit = defineEmits<{
  (e: "registered", payload: Record<string, any>): void;
  /** 本轮或恢复的会话给出了推荐科室时通知外层刷新分诊结论与 3D 导航。 */
  (e: "triage-updated", payload: Record<string, any>): void;
  /** 患者点击“开启新问诊”后通知外层清空上一次的分诊结论与 3D 导航科室。 */
  (e: "triage-reset"): void;
}>();

interface ChatItem {
  role: "user" | "assistant";
  text: string;
  stage?: string;
}

const loading = ref(false);
const confirming = ref(false);
const sessionId = ref<number | null>(null);
const inputMessage = ref("");
const medicalHistory = ref("");
const selectedScheduleId = ref<number | null>(null);
/** 患者本次点击选择的排班，用于在没有重新请求的窗口里还原确认卡的科室/医生/费用。 */
const confirmedSchedule = ref<any | null>(null);
const messages = ref<ChatItem[]>([]);
const lastResponse = ref<AiAgentResponse | null>(null);
const pendingAction = ref<AiPendingActionView | null>(null);
const lastToolCalls = ref<ToolCallTrace[]>([]);
const lastMode = ref("SPRING_AI");
const lastRecordId = ref<number | null>(null);
const registrationResult = ref<Record<string, any> | null>(null);

/** 点击“开启新问诊”后记录被放弃的会话号，刷新页面也不再恢复这段旧对话。 */
const TRIAGE_RESET_SKIP_KEY = "cloudclinic:triage-reset-skip-session";

const structured = computed<Record<string, any>>(() => lastResponse.value?.structuredData || {});

const followUpQuestions = computed<string[]>(() => {
  const list = structured.value.followUpQuestions;
  return Array.isArray(list) ? list.filter((x) => typeof x === "string" && x.trim()) : [];
});

const recommendedDepartments = computed<any[]>(() => {
  const list = structured.value.recommendedDepartments;
  if (Array.isArray(list) && list.length) return list;
  if (structured.value.recommendedDepartmentName) {
    return [{ departmentId: structured.value.recommendedDepartmentId, departmentName: structured.value.recommendedDepartmentName }];
  }
  return [];
});

const availableSchedules = computed<any[]>(() => {
  const list = structured.value.availableSchedules;
  return Array.isArray(list) ? list : [];
});

/** 当前选中的排班：优先取本轮返回的排班列表，缺失时回落到患者刚点选的那条。 */
const selectedSchedule = computed<any | null>(() => {
  const id = selectedScheduleId.value;
  if (id != null) {
    const matched = availableSchedules.value.find((item: any) => Number(item.scheduleId ?? item.id) === id);
    if (matched) return matched;
  }
  if (confirmedSchedule.value) return confirmedSchedule.value;
  // 只剩一个候选号源时，确认的就是它（模型代为选定时患者没再点排班）
  return availableSchedules.value.length === 1 ? availableSchedules.value[0] : null;
});

/** 确认卡只展示患者能核对的中文信息，不渲染后端 payload 的内部字段名。 */
const pendingRegistration = computed(() => {
  // 后端随待确认动作下发的结构化摘要优先级最高，避免前端靠排班列表反推错号源
  const view = structured.value.pendingRegistration;
  if (view && typeof view === "object" && (view.departmentName || view.doctorName)) {
    return {
      department: String(view.departmentName || "—"),
      doctor: String(view.doctorName || "—"),
      date: formatDate(view.scheduleDate),
      timeSlot: formatSlot(view.timeSlot) || "—",
      fee: `¥${Number(view.registrationFee ?? 0).toFixed(2)}`
    };
  }
  const schedule = selectedSchedule.value;
  if (!schedule) return null;
  return {
    department: String(schedule.departmentName || "—"),
    doctor: String(schedule.doctorName || "—"),
    date: formatDate(schedule.scheduleDate),
    timeSlot: formatSlot(schedule.timeSlot) || "—",
    fee: `¥${Number(schedule.registrationFee ?? 0).toFixed(2)}`
  };
});

const extractedEntries = computed(() => {
  const info = structured.value.extractedInfo || {};
  const map: Array<{ label: string; value: string }> = [];
  if (info.chiefComplaint) map.push({ label: "主诉", value: String(info.chiefComplaint) });
  if (info.duration) map.push({ label: "持续时间", value: String(info.duration) });
  if (info.severity) map.push({ label: "严重程度", value: String(info.severity) });
  if (info.urgencyLevel) map.push({ label: "紧急度", value: String(info.urgencyLevel) });
  if (Array.isArray(info.accompanyingSymptoms) && info.accompanyingSymptoms.length) {
    map.push({ label: "伴随症状", value: info.accompanyingSymptoms.join("、") });
  }
  if (info.medicalHistory) map.push({ label: "既往史", value: String(info.medicalHistory) });
  if (info.allergyHistory) map.push({ label: "过敏史", value: String(info.allergyHistory) });
  if (info.medication) map.push({ label: "用药情况", value: String(info.medication) });
  return map;
});

function renderMarkdown(raw: string) {
  const escaped = String(raw || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const lines = escaped.split(/\r?\n/);
  const html: string[] = [];
  let inList = false;
  for (const line of lines) {
    const trimmed = line.trim();
    const formatted = trimmed.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
    if (/^([-*•]|\d+\.)\s+/.test(trimmed)) {
      if (!inList) {
        html.push("<ul>");
        inList = true;
      }
      html.push(`<li>${formatted.replace(/^([-*•]|\d+\.)\s+/, "")}</li>`);
    } else {
      if (inList) {
        html.push("</ul>");
        inList = false;
      }
      if (trimmed) html.push(`<p>${formatted}</p>`);
    }
  }
  if (inList) html.push("</ul>");
  return html.join("");
}

function stageLabel(stage: string) {
  const labels: Record<string, string> = {
    COLLECTING: "信息采集中",
    RECOMMENDED: "已推荐科室与排班",
    CONFIRMING: "待确认挂号",
    REGISTERED: "已完成挂号"
  };
  return labels[stage] || stage;
}

function formatSlot(slot?: string) {
  if (slot === "MORNING") return "上午";
  if (slot === "AFTERNOON") return "下午";
  if (slot === "EVENING") return "夜间";
  return slot || "";
}

function formatDate(value?: string) {
  const raw = String(value || "").trim();
  const matched = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw);
  if (!matched) return raw || "—";
  const year = matched[1] ?? "";
  const month = matched[2] ?? "";
  const day = matched[3] ?? "";
  const week = "日一二三四五六"[new Date(Number(year), Number(month) - 1, Number(day)).getDay()];
  return `${year}-${month}-${day}（周${week}）`;
}

/** 确认弹窗与确认卡使用同一份中文摘要，避免再出现 scheduleId=… 这类字段名。 */
function registrationConfirmText() {
  const info = pendingRegistration.value;
  if (!info) return "号源信息已失效，请重新选择排班。";
  return `就诊科室：${info.department}\n出诊医生：${info.doctor}\n就诊日期：${info.date} ${info.timeSlot}\n挂号费：${info.fee}`;
}

function applyQuickQuestion(q: string) {
  // 追问提示只能作为回答的引导，不能把问题本身当成患者消息发出去
  const prefix = `关于“${q}”：`;
  inputMessage.value = inputMessage.value.includes(prefix) ? inputMessage.value : prefix;
}

function resetConversation() {
  conversationTouched = true;
  if (sessionId.value) {
    try {
      sessionStorage.setItem(TRIAGE_RESET_SKIP_KEY, String(sessionId.value));
    } catch {
      // 隐私模式禁用 storage 时仅本次页面内不再恢复
    }
  }
  sessionId.value = null;
  inputMessage.value = "";
  medicalHistory.value = "";
  selectedScheduleId.value = null;
  confirmedSchedule.value = null;
  messages.value = [];
  lastResponse.value = null;
  pendingAction.value = null;
  lastToolCalls.value = [];
  lastRecordId.value = null;
  registrationResult.value = null;
  // 旧推荐结论不能继续留在下方“分诊建议”卡和 3D 导航里
  emit("triage-reset");
}

/** 本轮模型给出推荐科室时，立即把结论同步给外层（结果卡、3D 导航）。 */
function emitAgentTriage(res: AiAgentResponse) {
  const structuredData: Record<string, any> = res.structuredData || {};
  const list = Array.isArray(structuredData.recommendedDepartments)
    ? structuredData.recommendedDepartments
    : [];
  const primary = list.find((item: any) => item && String(item.departmentName || item.name || "").trim());
  if (!primary) return;
  const extracted = structuredData.extractedInfo || {};
  emit("triage-updated", {
    sessionId: sessionId.value,
    departmentId: primary.departmentId ?? primary.id ?? null,
    departmentName: String(primary.departmentName || primary.name).trim(),
    reason: primary.reason || "",
    summary: res.reply || "",
    urgency: extracted.urgencyLevel || "",
    aiStatus: res.mode === "DEGRADED" ? "DEGRADED" : "SUCCEEDED",
    recommendedDoctors: [],
    restored: false
  });
}

let restoreToken: string | null = null;
let conversationTouched = false;

/**
 * 刷新页面或切换标签后恢复最近一次预问诊会话：聊天记录、推荐科室都从后端会话读回，
 * 否则服务端已记住上下文、页面却是空白，患者会重复描述或看不懂为什么 AI 知道旧信息。
 */
async function restoreLatestSession() {
  const token = props.token;
  if (!token || restoreToken === token) return;
  restoreToken = token;
  if (conversationTouched) return;
  try {
    const info = await patientApi.info(token);
    const recentId = info?.recentPreConsultation?.sessionId;
    if (!recentId || conversationTouched || messages.value.length) return;
    const skippedId = Number(sessionStorage.getItem(TRIAGE_RESET_SKIP_KEY) || 0);
    if (skippedId && Number(recentId) === skippedId) return;
    const session = await patientApi.preConsultation(recentId, token);
    if (conversationTouched || messages.value.length) return;
    applyRestoredSession(session);
  } catch {
    // 历史会话恢复失败不阻断新的问诊
  }
}

function applyRestoredSession(session: any) {
  if (!session) return;
  const sid = Number(session.sessionId ?? session.id);
  if (Number.isFinite(sid) && sid > 0) sessionId.value = sid;
  const list = Array.isArray(session.messages) ? session.messages : [];
  const restored: ChatItem[] = [];
  for (const item of list) {
    const role = String(item?.role || "").toUpperCase();
    const content = String(item?.content || "").trim();
    if (!content) continue;
    if (role === "PATIENT") restored.push({ role: "user", text: content });
    else if (role === "AI") restored.push({ role: "assistant", text: content });
  }
  if (restored.length) messages.value = restored;
  if (session.medicalHistory) medicalHistory.value = String(session.medicalHistory);
  const triage = session.triageResult;
  const departmentName = String(triage?.departmentName || session.recommendedDepartmentName || "").trim();
  if (departmentName) {
    emit("triage-updated", {
      sessionId: sessionId.value,
      departmentId: triage?.departmentId ?? session.recommendedDepartmentId ?? null,
      departmentName,
      reason: triage?.reason || "",
      summary: triage?.summary || "",
      urgency: triage?.urgency || session.urgency || "",
      aiStatus: triage?.aiCallStatus || session.aiCallStatus || "",
      recommendedDoctors: Array.isArray(triage?.recommendedDoctors) ? triage.recommendedDoctors : [],
      restored: true
    });
  }
}

watch(
  () => props.token,
  (token) => {
    if (token) void restoreLatestSession();
  },
  { immediate: true }
);

async function sendChat(overrideScheduleId?: number) {
  const text = inputMessage.value.trim() || (overrideScheduleId ? `我选择排班 #${overrideScheduleId} 进行挂号` : "");
  if (!text) return;
  conversationTouched = true;
  loading.value = true;
  registrationResult.value = null;
  try {
    messages.value.push({ role: "user", text });
    const res = await aiAgentApi.triageChat(
      {
        sessionId: sessionId.value,
        message: text,
        medicalHistory: medicalHistory.value.trim() || undefined,
        selectedScheduleId: overrideScheduleId ?? selectedScheduleId.value ?? undefined
      },
      props.token
    );
    inputMessage.value = "";
    lastResponse.value = res;
    lastToolCalls.value = res.toolCalls || [];
    lastMode.value = res.mode || "SPRING_AI";
    lastRecordId.value = res.recordId ?? null;
    if (res.structuredData?.preConsultationSessionId) {
      sessionId.value = Number(res.structuredData.preConsultationSessionId);
    }
    pendingAction.value = res.pendingAction || null;
    messages.value.push({
      role: "assistant",
      text: res.reply || "已为您完成分诊分析与出诊排班查询。",
      stage: res.stage
    });
    emitAgentTriage(res);
  } catch (error: any) {
    ElMessage.error(error?.message || "AI 导诊请求失败");
  } finally {
    loading.value = false;
  }
}

async function chooseSchedule(schedule: any) {
  const id = Number(schedule.scheduleId || schedule.id);
  if (!id) return;
  selectedScheduleId.value = id;
  confirmedSchedule.value = schedule;
  await sendChat(id);
}

async function confirmRegistration() {
  if (!pendingAction.value) return;
  try {
    await ElMessageBox.confirm(
      `请确认以下挂号信息：\n${registrationConfirmText()}`,
      "确认挂号",
      { type: "warning", confirmButtonText: "确认挂号", cancelButtonText: "取消" }
    );
  } catch {
    return;
  }
  confirming.value = true;
  try {
    const res = await aiAgentApi.triageConfirm(
      {
        pendingActionId: pendingAction.value.pendingActionId,
        confirmationToken: pendingAction.value.confirmationToken
      },
      props.token
    );
    lastResponse.value = res;
    lastToolCalls.value = res.toolCalls || [];
    lastMode.value = res.mode || "SPRING_AI";
    lastRecordId.value = res.recordId ?? null;
    pendingAction.value = null;
    registrationResult.value = res.structuredData?.registration || res.structuredData || {};
    messages.value.push({
      role: "assistant",
      text: res.reply || "已为您创建挂号单。",
      stage: res.stage
    });
    ElMessage.success("预约挂号成功");
    emit("registered", registrationResult.value || {});
  } catch (error: any) {
    ElMessage.error(error?.message || "AI 挂号确认失败");
  } finally {
    confirming.value = false;
  }
}
</script>

<style scoped src="./TriageAgentPanel.css"></style>
