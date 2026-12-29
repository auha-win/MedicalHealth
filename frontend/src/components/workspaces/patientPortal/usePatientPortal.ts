import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch
} from "vue";
import { useRoute } from "vue-router";
import { ElMessage, ElMessageBox } from "element-plus";
import {
  Bell,
  Calendar,
  ChatDotRound,
  CircleCheck,
  Close,
  Document,
  FirstAidKit,
  Location,
  Refresh,
  Tickets,
  Wallet
} from "@element-plus/icons-vue";
import { useAuthStore } from "../../../stores/auth";
import { useNotificationStore } from "../../../stores/notification";
import { useWorkflowStore } from "../../../stores/workflow";
import type { ChargeBill, DispenseOrder, PrescriptionRecord, ScheduleItem } from "../../../types";
import type { EvidenceDetailItem, EvidenceSection, EvidenceTimelineItem } from "../../common/evidence";
import { buildPatientJourney, journeySignature, resolveActiveVisitCaseId } from "../../navigation/patientJourney";
import { floorLabel, NAV_NODE_MAP } from "../../navigation/pumchModel";
import { useHospitalNavigation } from "../../navigation/useHospitalNavigation";
import {
  getOrCreateSyncCode,
  navLiveSnapshot,
  writeCompanionSnapshot,
  type CompanionSnapshot
} from "../../navigation/companionSnapshot";
import { groupForPortalTab, patientTabGroup } from "../../../utils/patientTab";
import { useVisitCode } from "../../../utils/visitCode";

/**
 * 患者门户的状态与业务行为。
 * 页面已拆分为多个子组件，父组件把本 composable 的返回值作为 portalContext 传给子组件；
 * 子组件在 setup 中直接返回该对象，因此原模板中的绑定名无需改动。
 */
export function usePatientPortal() {
const auth = useAuthStore();
const route = useRoute();
const notifications = useNotificationStore();
const workflow = useWorkflowStore();
const { navState, openNavigation, clearFocus, closeNavigation, resetNavProgress } = useHospitalNavigation();
const activeTab = ref("triage");
const tabGroup = patientTabGroup;
const showLegacyTriageForm = ref(false);
/** 诊疗页签折叠分组：默认展开第一组，避免 2000px+ 长页面一次铺开 */
const openCareGroup = ref<string>("");
const careGroups = computed(() => [
  {
    key: "exam",
    label: "检查检验",
    count: workflow.examTasks.length + workflow.labTasks.length
  },
  {
    key: "prescription",
    label: "处方",
    count: workflow.prescriptions.length
  },
  {
    key: "dispense",
    label: "取药",
    count: workflow.dispenseOrders.length
  },
  {
    key: "treatment",
    label: "处置",
    count: workflow.treatmentTasks.length
  }
].filter((group) => group.count > 0));
watch(
  careGroups,
  (groups) => {
    if (!groups.some((group) => group.key === openCareGroup.value)) {
      openCareGroup.value = groups[0]?.key || "";
    }
  },
  { immediate: true }
);
const tabsAnchorRef = ref<HTMLElement | null>(null);
const refreshing = ref(false);
const patientAction = ref("");
const detailVisible = ref(false);
const detailTitle = ref("详情");
const detailSubtitle = ref("");
const detailSummary = ref<EvidenceDetailItem[]>([]);
const detailTimeline = ref<EvidenceTimelineItem[]>([]);
const detailSections = ref<EvidenceSection[]>([]);
const detailEvidence = ref<string[]>([]);
const detailRaw = ref<unknown>();
const billDetailVisible = ref(false);
const currentBillDetail = ref<ChargeBill | null>(null);
/** 电子就诊码弹层开关 */
const showVisitCode = ref(false);
/** 就诊卡内嵌小二维码：首屏直接可见，点击打开放大弹层 */
const { dataUrl: visitCodeUrl, displayCode: visitDisplayCode } = useVisitCode(
  () => workflow.patient.recordNo,
  () => workflow.patient.patientId
);
const MOBILE_PHONE_PATTERN = /^1[3-9]\d{9}$/;

const triageForm = reactive({
  chiefComplaint: "",
  symptomDescription: "",
  medicalHistory: "",
  visitPurpose: ""
});

const unpaidBills = computed(() => workflow.bills.filter((bill) => bill.status === "UNPAID"));
const paidBills = computed(() => workflow.bills.filter((bill) => bill.status === "PAID"));
const hasArchivedRecord = computed(() => workflow.medicalRecords.some((item) => String(item.status).toUpperCase() === "ARCHIVED"));

const activeNavVisitCaseId = computed(() =>
  resolveActiveVisitCaseId(
    workflow.registration,
    workflow.registrations,
    workflow.visitCase,
    workflow.visitOverviews
  )
);

const activeNavRegistrationId = computed(() => {
  const latest = [workflow.registration, ...workflow.registrations]
    .filter((item): item is NonNullable<typeof item> => Boolean(item))
    .sort((a, b) => (b.id ?? 0) - (a.id ?? 0))[0];
  if (!latest || String(latest.status || "").toUpperCase() === "CANCELLED") return null;
  return latest.id ?? null;
});

const navJourney = computed(() =>
  buildPatientJourney(
    {
      triageDepartment:
        workflow.triage?.recommendedDepartmentName ||
        workflow.triage?.departmentName ||
        workflow.triage?.department ||
        workflow.triage?.recommendedDepartment,
      registration: workflow.registration,
      registrations: workflow.registrations,
      bills: workflow.bills,
      examTasks: workflow.examTasks,
      labTasks: workflow.labTasks,
      treatmentTasks: workflow.treatmentTasks,
      prescriptions: workflow.prescriptions,
      dispenseOrders: workflow.dispenseOrders,
      hasArchivedRecord: hasArchivedRecord.value,
      visitCaseId: activeNavVisitCaseId.value,
      visitOverviews: workflow.visitOverviews
    },
    new Set(navState.completedNodeIds),
    false
  )
);

const navNextDestination = computed(() => {
  const first = navJourney.value.pendingTasks[0];
  if (!first) return "1F 东门出口 · 就诊已完成";
  const node = NAV_NODE_MAP[first.navTargetNodeId || first.nodeId];
  const fl = node ? floorLabel(node.floor) : "1F";
  const rawLabel = (first.customLabel || node?.shortName || "门诊大厅").trim();
  return rawLabel.startsWith(fl) ? rawLabel : `${fl} ${rawLabel}`;
});

/** 导航卡片的动作提示。与就诊进度条的阶段文案去重：进度条讲"走到第几步"，
 *  这里只讲"到了之后做什么"，并说明点击后的收益。 */
const navNextAction = computed(() => {
  const action = navJourney.value.pendingTasks[0]?.portalActionLabel?.trim();
  return action ? `${action} · 点击查看 3D 路线` : "点击查看 3D 路线";
});

const COMPANION_BROADCAST_DEBOUNCE_MS = 1000;
let companionBroadcastTimer: ReturnType<typeof setTimeout> | null = null;
let lastCompanionBroadcastKey = "";

function companionNowLabel(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false });
}

function fallbackCompanionEtaMinutes(): number {
  const pendingCount = navJourney.value.pendingTasks.length;
  return pendingCount > 0 ? Math.max(1, pendingCount * 4) : 0;
}

function buildLiveCompanionSnapshot(): CompanionSnapshot {
  const journey = navJourney.value;
  const currentFloor = NAV_NODE_MAP[navState.currentNodeId]?.floor ?? 1;
  const planMatchesCurrentJourney =
    Boolean(navLiveSnapshot.journeySignature) &&
    navLiveSnapshot.journeySignature === journeySignature(journey);
  if (planMatchesCurrentJourney) {
    return {
      code: getOrCreateSyncCode("live"),
      stageBadge: navLiveSnapshot.stageBadge || journey.stageBadge,
      currentFloor:
        typeof navLiveSnapshot.currentFloor === "number" && Number.isFinite(navLiveSnapshot.currentFloor)
          ? navLiveSnapshot.currentFloor
          : currentFloor,
      nextStopLabel: navLiveSnapshot.nextStopLabel || navNextDestination.value,
      etaMinutes:
        typeof navLiveSnapshot.etaMinutes === "number" && Number.isFinite(navLiveSnapshot.etaMinutes)
          ? navLiveSnapshot.etaMinutes
          : fallbackCompanionEtaMinutes(),
      modeLabel: navLiveSnapshot.modeLabel || "智能导航 · 全程陪同",
      updatedAt: companionNowLabel(),
      scope: "live"
    };
  }
  return {
    code: getOrCreateSyncCode("live"),
    stageBadge: journey.stageBadge,
    currentFloor,
    nextStopLabel: navNextDestination.value,
    etaMinutes: fallbackCompanionEtaMinutes(),
    modeLabel: "标准导航 · 全程陪同",
    updatedAt: companionNowLabel(),
    scope: "live"
  };
}

const liveCompanionSnapshot = computed<CompanionSnapshot>(() => buildLiveCompanionSnapshot());

// Always-on, debounced companion sync. A matching AI live snapshot keeps the
// panel's more precise plan; otherwise we fall back to the live journey state.
watch(
  liveCompanionSnapshot,
  () => {
    if (companionBroadcastTimer) clearTimeout(companionBroadcastTimer);
    companionBroadcastTimer = setTimeout(() => {
      companionBroadcastTimer = null;
      const snapshot = buildLiveCompanionSnapshot();
      const valueKey = [
        snapshot.code,
        snapshot.stageBadge,
        snapshot.currentFloor,
        snapshot.nextStopLabel,
        snapshot.etaMinutes,
        snapshot.modeLabel,
        snapshot.scope || ""
      ].join("|");
      if (valueKey === lastCompanionBroadcastKey) return;
      lastCompanionBroadcastKey = valueKey;
      writeCompanionSnapshot(snapshot, "medicalhealth-twin-sync");
    }, COMPANION_BROADCAST_DEBOUNCE_MS);
  },
  { immediate: true }
);

async function scrollToTabs() {
  await nextTick();
  tabsAnchorRef.value?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function handleNavJumpTab(tab: "triage" | "register" | "queue" | "billing" | "medicine" | "record") {
  activeTab.value = tab;
  scrollToTabs();
}
const recommendedDoctors = computed(() => workflow.triage?.recommendedDoctors || []);
const triageDepartmentName = computed(() => String(
  workflow.triage?.departmentName
  || workflow.triage?.recommendedDepartmentName
  || workflow.triage?.department
  || workflow.triage?.recommendedDepartment
  || ""
).trim());
/**
 * 只有真正给出了推荐科室（或推荐医生）才算分诊结论。此前只要存在会话 id 就会渲染
 * “分诊结果 / 推荐科室”卡片，把 AI 的追问原文当成结论展示，患者完全看不懂。
 */
const hasTriageRecommendation = computed(() => Boolean(
  triageDepartmentName.value
  || workflow.triage?.departmentId
  || workflow.triage?.recommendedDepartmentId
  || recommendedDoctors.value.length > 0
));
const recommendedDoctorsText = computed(() => recommendedDoctors.value
  .map((doctor: any) => doctor.doctorName || doctor.name || doctor.title || "")
  .filter(Boolean)
  .join("、"));
const triageStatusText = computed(() => {
  const status = String(workflow.triage?.aiCallStatus || workflow.triage?.aiStatus || workflow.triage?.status || "").toUpperCase();
  if (["COMPLETED", "SUCCEEDED", "AI_COMPLETED", "TRIAGE_COMPLETED"].includes(status)) return "AI 已完成";
  if (["DEGRADED", "DEGRADED_COMPLETED", "FALLBACK"].includes(status)) return "降级推荐";
  return "";
});
/** 去掉内部摘要前缀、知识库引用段与 Markdown 记号，只保留患者看得懂的建议文字。 */
function patientTriageText(raw: unknown) {
  let value = String(raw || "").trim();
  if (!value) return "";
  value = value.replace(/^患者主诉：[\s\S]*?；AI\s*导诊回复：/, "");
  value = value.replace(/(?:^|\n)\s*\*{0,2}\s*(?:以上)?(?:知识库|RAG)\s*(?:依据|参考|命中|摘要)[\s\S]*$/i, "");
  value = value.replace(/\*\*(.+?)\*\*/g, "$1").replace(/^#+\s*/gm, "").replace(/^\s*[-*•]\s+/gm, "");
  return value.replace(/\n{3,}/g, "\n\n").trim();
}
const triageReasonText = computed(() => {
  const text = patientTriageText(workflow.triage?.reason || workflow.triage?.summary);
  return text || "AI 已结合你的主诉给出分诊建议，最终以医生面诊判断为准。";
});
const registrationPaymentText = computed(() => {
  if (!workflow.registration && !workflow.registrations.length) return "未挂号";
  return formatPaymentStatus((workflow.registration || workflow.registrations[0])?.paymentStatus);
});
const hasCareTasks = computed(() => Boolean(
  workflow.prescriptions.length
  || workflow.dispenseOrders.length
  || workflow.examTasks.length
  || workflow.labTasks.length
  || workflow.treatmentTasks.length
));
const careTaskCount = computed(() => (
  workflow.prescriptions.length
  + workflow.dispenseOrders.length
  + workflow.examTasks.length
  + workflow.labTasks.length
  + workflow.treatmentTasks.length
));

const selectedScheduleText = computed(() => {
  const schedule = workflow.selectedSchedule;
  if (!schedule) return "未选择排班";
  return `${schedule.departmentName} · ${schedule.doctorName} · ${schedule.scheduleDate} ${formatTimeSlot(schedule.timeSlot)}`;
});

const currentRegistration = computed(() => workflow.registration || workflow.registrations[0]);
const currentRegistrationStatus = computed(() => String(currentRegistration.value?.status || "").toUpperCase());
const TERMINAL_REGISTRATION_STATUSES = new Set(["COMPLETED", "CANCELLED", "DONE", "ARCHIVED"]);
const CANCELLABLE_REGISTRATION_STATUSES = new Set(["WAIT_PAY_BILL_PENDING", "WAITING_PAYMENT"]);
const completedRegistrationStatuses = new Set(["COMPLETED", "DONE", "ARCHIVED"]);

const currentVisitOverview = computed(() => {
  const registration = currentRegistration.value;
  if (!registration) return undefined;
  if (workflow.visitCase && workflow.visitCase.registrationId === registration.id) {
    return workflow.visitCase;
  }
  return workflow.visitOverviews.find((overview) => overview.registrationId === registration.id);
});

/**
 * 挂号状态只描述“能不能进诊室”，医嘱一旦开立，患者真正要看的进度就是检查检验/取药。
 * 医生开单后原始挂号记录可能仍是 WAITING，卡片若直接读 status 就会误显示“候诊中”。
 * 这里按当前就诊的真实阶段覆盖显示文案，不改动后端挂号状态机。
 */
const currentClinicalPhaseLabel = computed(() => {
  const registration = currentRegistration.value;
  if (!registration) return "";
  const status = String(registration.status || "").toUpperCase();
  if (status === "CANCELLED" || completedRegistrationStatuses.has(status)) return "";

  const pending = navJourney.value.pendingTasks;
  if (pending.some((seed) => seed.stage === "EXAMS")) return "待检查";
  if (pending.some((seed) => seed.stage === "PHARMACY")) return "待取药";

  const visitStatus = String(currentVisitOverview.value?.status || "").toUpperCase();
  if (visitStatus === "ORDER_CONFIRMED") return "医嘱已确认";
  if (visitStatus === "IN_CONSULTATION") return "接诊中";
  return "";
});

const currentRegistrationText = computed(() => {
  const item = currentRegistration.value;
  if (!item) return "";
  return [
    `${item.departmentName || "门诊"} · ${item.doctorName || "医生"}`,
    [item.appointmentDate, formatTimeSlot(item.timeSlot)].filter(Boolean).join(" "),
    registrationStatusText(item),
    formatPaymentStatus(item.paymentStatus)
  ].filter(Boolean).join(" · ");
});
const currentQueueTicketId = computed(() => currentRegistration.value?.queueTicketId);
const currentQueueTicket = computed(() => workflow.queue.find((item) => Number(item.id) === currentQueueTicketId.value));

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

const nextStepTitle = computed(() => {
  if (!workflow.registration && !workflow.registrations.length) return "选择推荐排班";
  const status = String(currentRegistration.value?.status || "").toUpperCase();
  if (completedRegistrationStatuses.has(status) || hasArchivedRecord.value) return "就诊已完成";
  if (status === "CANCELLED") return "挂号已取消";
  const phaseLabel = currentClinicalPhaseLabel.value;
  if (phaseLabel === "待检查") return "前往检查";
  if (phaseLabel === "待取药") return "前往取药";
  if (phaseLabel === "医嘱已确认") return "查看检查与医嘱";
  if (status === "IN_CONSULTATION") return "医生接诊中";
  if (unpaidBills.value.length) return "完成缴费";
  return currentQueueTicketId.value ? "查看候诊状态" : "等待系统生成候诊号";
});

const nextStepDescription = computed(() => {
  const ticket = currentQueueTicket.value?.ticketNo || currentQueueTicket.value?.no || currentQueueTicketId.value;
  const status = String(currentRegistration.value?.status || "").toUpperCase();
  if (!workflow.registration && !workflow.registrations.length) return "提交分诊后查询推荐科室排班并挂号。";
  if (completedRegistrationStatuses.has(status) || hasArchivedRecord.value) {
    return "挂号、候诊、诊疗、发药和病历归档已闭环，可在诊疗/病历标签查看详情。";
  }
  if (status === "CANCELLED") return "该挂号已取消，可重新选择排班并挂号。";
  const phaseLabel = currentClinicalPhaseLabel.value;
  if (phaseLabel === "待检查") {
    return "医生已开单，请按 3D 导航逐站完成检查检验，再继续后续就诊步骤。";
  }
  if (phaseLabel === "待取药") return "医生已开方，请前往 1F 门诊药房取药。";
  if (phaseLabel === "医嘱已确认") return "医生已确认本次医嘱，可在诊疗页查看检查检验与用药安排。";
  if (status === "IN_CONSULTATION") return "医生已接诊，请按医生指引完成诊疗、检查检验、处置或取药。";
  if (unpaidBills.value.length) return "缴费后系统会尝试生成候诊队列。";
  if (ticket) return `当前候诊序号 ${ticket}，请留意叫号。`;
  return "缴费已完成，请等待候诊队列刷新。";
});

/** 待办提醒：汇总当前需要患者处理的事项，点击直达对应页签。
 *  数据全部来自现有 store，不新增任何后端接口。 */
const todoItems = computed(() => {
  const items: Array<{
    key: string;
    label: string;
    tab: string;
    tone: "urgent" | "info" | "success";
  }> = [];

  // 待缴费：阻塞后续候诊队列，优先级最高
  if (unpaidBills.value.length) {
    const total = unpaidBills.value.reduce(
      (sum, bill) => sum + Number(bill.totalAmount ?? bill.amount ?? 0),
      0
    );
    items.push({
      key: "billing",
      label: `${unpaidBills.value.length} 笔待缴费 · 共 ￥${total.toFixed(2)}`,
      tab: "billing",
      tone: "urgent"
    });
  }

  // 待就诊：有挂号但尚未进入接诊。医生已经开单、进入检查/取药阶段后，
  // 原始挂号状态可能仍停留在 WAITING，此时不应再提示“待就诊”。
  const waitingReg = workflow.registrations.filter((item) => {
    const status = String(item.status || "").toUpperCase();
    if (TERMINAL_REGISTRATION_STATUSES.has(status) || status === "IN_CONSULTATION") return false;
    if (item.id === currentRegistration.value?.id && currentClinicalPhaseLabel.value) return false;
    return true;
  });
  if (waitingReg.length) {
    items.push({
      key: "queue",
      label: `${waitingReg.length} 个挂号待就诊`,
      tab: "queue",
      tone: "info"
    });
  }

  // 报告已出但未确认
  const reportedTasks = [...workflow.examTasks, ...workflow.labTasks].filter((task) => {
    const status = String(task.status || "").toUpperCase();
    return status === "REPORTED" || status === "FINAL_RESULT";
  });
  if (reportedTasks.length) {
    items.push({
      key: "report",
      label: `${reportedTasks.length} 项报告已出`,
      tab: "medicine",
      tone: "success"
    });
  }

  // 待取药
  const pendingDispense = workflow.dispenseOrders.filter((order) => {
    const status = String(order.status || "").toUpperCase();
    return status === "PENDING" || status === "DISPENSE_PENDING" || status === "PENDING_DISPENSE";
  });
  if (pendingDispense.length) {
    items.push({
      key: "dispense",
      label: `${pendingDispense.length} 张处方待取药`,
      tab: "medicine",
      tone: "info"
    });
  }

  // 待执行的检查/检验/处置：CREATED 是缴费后刚生成的任务，
  // 此时患者还没到检查科室执行，不能因为状态名不是 READY 就漏掉待办。
  const finishedTaskStatuses = new Set([
    "COMPLETED",
    "FINAL_RESULT",
    "FINAL_RESULT_CONFIRMED",
    "REPORTED",
    "CANCELLED",
    "MANUAL_CLOSED"
  ]);
  const pendingTasks = [...workflow.examTasks, ...workflow.labTasks].filter((task) => {
    const status = String(task.status || "").toUpperCase();
    return status !== "" && !finishedTaskStatuses.has(status);
  });
  if (pendingTasks.length) {
    items.push({
      key: "task",
      label: `${pendingTasks.length} 项检查待执行`,
      tab: "medicine",
      tone: "info"
    });
  }

  return items;
});

/** 挂号三步进度条：选择号源 → 确认挂号 → 完成缴费。
 *  状态全部由现有 store 推导，不新增接口。 */
const registrationSteps = computed(() => {
  const reg = currentRegistration.value;
  // 已有挂号时必然已经完成选号，不能回退显示「选择号源」为当前步骤
  const hasSchedule = Boolean(reg || workflow.selectedSchedule || workflow.schedules.length);
  const paid = Boolean(reg) && (
    String(reg?.paymentStatus || "").toUpperCase() === "PAID" || unpaidBills.value.length === 0
  );
  return [
    { label: "选择号源", status: hasSchedule ? "done" : "active" },
    { label: "确认挂号", status: reg ? "done" : hasSchedule ? "active" : "upcoming" },
    { label: "完成缴费", status: reg ? (paid ? "done" : "active") : "upcoming" }
  ];
});

/** 号源状态双编码：颜色之外提供文字，符合 WCAG 2.1 AA 状态表达要求。 */
function quotaStatus(quota?: number) {
  const n = Number(quota ?? 0);
  if (n <= 0) return { label: "已满", tone: "full" };
  if (n <= 5) return { label: `余号少 · ${n}`, tone: "low" };
  return { label: `可挂 · ${n}`, tone: "ok" };
}

/** 就诊进度条：复用 buildPatientJourney 的阶段状态，不新造数据。
 *  5 阶段为 挂号 → 接诊 → 医技 → 药房 → 离院。 */
const journeyStages = computed(() => navJourney.value.stages);

const journeyHasProgress = computed(() =>
  journeyStages.value.some((stage) => stage.status === "done" || stage.status === "active")
);

/** 全部业务页签 key 白名单，供 URL 参数 patientTab 深链校验使用。 */
const PORTAL_TAB_KEYS = ["triage", "register", "queue", "billing", "medicine", "record"];

/** 金刚区：4 大高频任务 + 3 个次要入口，按医院小程序范式与页签功能区分。 */
const portalActions = computed(() => [
  {
    key: "register",
    label: "预约挂号",
    caption: workflow.registration || workflow.registrations.length
      ? registrationStatusText(currentRegistration.value)
      : "选科室与号源",
    icon: Tickets,
    done: Boolean(workflow.registration || workflow.registrations.length),
    primary: true
  },
  {
    key: "billing",
    label: "门诊缴费",
    caption: unpaidBills.value.length
      ? `${unpaidBills.value.length} 笔待支付`
      : (workflow.bills.length ? "费用已处理" : "查费用明细"),
    icon: Wallet,
    done: workflow.bills.length > 0 && unpaidBills.value.length === 0,
    primary: true
  },
  {
    key: "medicine",
    label: "报告查询",
    caption: hasCareTasks.value ? `${careTaskCount.value} 项记录` : "检查与处方",
    icon: FirstAidKit,
    done: hasCareTasks.value,
    primary: true
  },
  {
    key: "queue",
    label: "候诊查询",
    caption: currentClinicalPhaseLabel.value || (currentQueueTicketId.value
      ? (formatOrderStatus(currentQueueTicket.value?.status || currentRegistrationStatus.value) || "已生成候诊号")
      : "叫号与排班"),
    icon: Calendar,
    done: Boolean(currentQueueTicketId.value),
    primary: true
  },
  {
    key: "triage",
    label: "智能导诊",
    caption: hasTriageRecommendation.value ? "建议已生成" : "不确定挂什么科",
    icon: ChatDotRound,
    done: hasTriageRecommendation.value,
    primary: false
  },
  {
    key: "record",
    label: "我的病历",
    caption: hasArchivedRecord.value ? "已归档" : "就诊记录",
    icon: Document,
    done: hasArchivedRecord.value,
    primary: false
  },
  {
    key: "nav",
    label: "院内导航",
    caption: "3D 实景指路",
    icon: Location,
    done: false,
    primary: false
  }
]);

const primaryActions = computed(() => portalActions.value.filter((item) => item.primary));
const secondaryActions = computed(() => portalActions.value.filter((item) => !item.primary));

function handlePortalAction(key: string) {
  if (key === "nav") {
    openNavigation();
    return;
  }
  activeTab.value = key;
  tabGroup.value = groupForPortalTab(key);
  scrollToTabs();
}

function amount(bill: ChargeBill) {
  return Number(bill.totalAmount ?? bill.amount ?? 0).toFixed(2);
}

function billTitle(bill: ChargeBill) {
  const map: Record<string, string> = {
    REGISTRATION: "挂号费",
    MEDICAL_ORDER: "检查/检验/处置费",
    EXAMINATION: "检查费",
    LAB_TEST: "检验费",
    PRESCRIPTION: "处方费",
    TREATMENT: "处置费"
  };
  return map[bill.businessType] || bill.businessType || "费用";
}

function billDisplayTitle(bill: ChargeBill) {
  const title = billTitle(bill);
  const itemName = String(bill.itemName || "").trim();
  if (!itemName || itemName === title) return title;
  return `${title} · ${itemName}`;
}

function billInvoices(billId?: number) {
  return workflow.invoices.filter((invoice) => invoice.chargeBillId === billId);
}

function invoiceSummary(bill: ChargeBill) {
  const count = billInvoices(bill.id).length;
  if (!count) return "";
  return count === 1 ? "发票已开具" : `发票 ${count} 张`;
}

function billCardSubtitle(bill: ChargeBill) {
  const parts = [
    bill.departmentName,
    bill.createdAt ? `生成时间 ${formatDateTime(bill.createdAt)}` : "",
    bill.visitCaseId ? "已关联本次就诊" : ""
  ].filter(Boolean);
  return parts.join(" · ") || "线上门诊费用";
}

function formatDateTime(value?: string | number | Date) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value).replace("T", " ").slice(0, 16);
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatDate(value?: string | number | Date) {
  if (!value) return "";
  const text = formatDateTime(value);
  return text ? text.slice(0, 10) : "";
}

function sanitizePatientText(value?: string) {
  if (!value) return "";
  const map: Record<string, string> = {
    LAB_TEST: "检验",
    EXAMINATION: "检查",
    TREATMENT: "处置",
    PRESCRIPTION: "处方",
    FINAL_RESULT_CONFIRMED: "结果已确认",
    FINAL_RESULT: "结果已回流",
    COMPLETED: "已完成",
    PAID: "已支付",
    ARCHIVED: "已归档",
    REGISTRATION: "挂号",
    BILLING: "收费",
    PAYMENT: "缴费",
    PHARMACY: "药房",
    MEDICAL_RECORD: "病历",
    MEDICAL_TECH: "检查检验",
    OUTPATIENT: "门诊"
  };
  const localized = Object.entries(map).reduce(
    (text, [key, label]) => text.replace(new RegExp(`\\b${key}\\b`, "g"), label),
    value
  );
  return localized
    .replace(/\s*(MR|RX|VIS|DP|PR|RF|PAY)[A-Za-z0-9-]+/g, "")
    .replace(/任务\s*#\d+/g, "任务")
    .replace(/发药单\s*#\d+/g, "发药记录")
    .replace(/费用单\s*#\d+/g, "费用记录")
    .replace(/:+/g, "：")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function formatTimeSlot(slot?: string) {
  const map: Record<string, string> = {
    MORNING: "上午",
    AFTERNOON: "下午",
    EVENING: "夜诊"
  };
  return map[slot || ""] || slot || "";
}

function formatPaymentStatus(status?: string) {
  const map: Record<string, string> = {
    UNPAID: "待支付",
    PAID: "已支付",
    SETTLED: "已结算",
    CANCELLED: "已取消",
    REFUNDING: "退款中",
    REFUNDED: "已退款"
  };
  return map[status || ""] || status || "待支付";
}

function isSystemNo(value?: string) {
  return /^(MR|RX|VIS|DP|PR|RF|PAY)[A-Za-z0-9-]+$/i.test(String(value || ""));
}

function formatOrderStatus(status?: string) {
  const map: Record<string, string> = {
    CREATED: "已创建",
    DRAFT: "待确认",
    PENDING: "待处理",
    WAITING: "候诊中",
    CALLED: "已叫号",
    SKIPPED: "已跳过",
    WAITING_PAYMENT: "待支付",
    UNPAID: "待支付",
    PAID: "已支付",
    ACCEPTED: "已接收",
    READY: "待执行",
    PREPARED: "已备药",
    IN_PROGRESS: "进行中",
    EXECUTING: "执行中",
    EXECUTED: "已执行",
    COMPLETED: "已完成",
    FINISHED: "已完成",
    REPORTED: "报告已出",
    FINAL_RESULT: "结果已回流",
    FINAL_RESULT_CONFIRMED: "结果已确认",
    CANCELLED: "已取消",
    CONFIRMED: "已确认",
    CONFIRMED_BOUND: "已完成审核",
    ORDER_CONFIRMED: "医嘱已确认",
    IN_CONSULTATION: "接诊中",
    TRIAGE_COMPLETED: "分诊已完成",
    DEGRADED_COMPLETED: "降级分诊已完成",
    BOUND_REGISTRATION: "已关联挂号",
    BOUND_VISIT: "已关联就诊",
    CLOSED: "已关闭",
    DISPENSE_PENDING: "待发药",
    PENDING_DISPENSE: "待发药",
    DISPENSED: "已发药",
    RETURN_REQUESTED: "退药复核中",
    RETURNED: "已退药",
    REJECTED: "已拒绝",
    FAILED: "失败",
    MANUAL_CLOSED: "人工关闭",
    REFUNDED: "已退款",
    PARTIALLY_REFUNDED: "部分退款",
    MANUAL_REQUIRED: "人工退药待处理",
    ARCHIVED: "已归档",
    NONE: "无",
    SAVED: "已保存"
  };
  return map[status || ""] || status || "";
}

function formatRiskLevel(status?: string) {
  const map: Record<string, string> = {
    LOW: "低风险",
    MEDIUM: "中风险",
    HIGH: "高风险",
    CRITICAL: "高危",
    UNKNOWN: "待评估"
  };
  return map[String(status || "").toUpperCase()] || status || "";
}

function formatDispenseStatus(status?: string) {
  const map: Record<string, string> = {
    WAITING: "待发药",
    PENDING: "待发药",
    DISPENSE_PENDING: "待发药",
    PENDING_DISPENSE: "待发药",
    PREPARING: "备药中",
    PREPARED: "已备药",
    DISPENSED: "已发药",
    RETURN_REQUESTED: "退药复核中",
    RETURNED: "已退药",
    REJECTED: "已拒绝",
    FAILED: "失败",
    MANUAL_CLOSED: "人工关闭"
  };
  return map[String(status || "").toUpperCase()] || formatOrderStatus(status);
}

function billTagType(status?: string) {
  if (status === "PAID" || status === "SETTLED") return "success";
  if (status === "REFUNDED") return "info";
  if (status === "REFUNDING") return "warning";
  if (status === "CANCELLED") return "info";
  return "warning";
}

function timelineType(status?: string): EvidenceTimelineItem["type"] {
  const normalized = String(status || "").toUpperCase();
  if (["PAID", "SETTLED", "SUCCEEDED", "DISPENSED", "RETURNED", "ARCHIVED", "COMPLETED", "FINISHED", "FINAL_RESULT_CONFIRMED"].includes(normalized)) {
    return "success";
  }
  if (["UNPAID", "WAITING_PAYMENT", "REFUNDING", "RETURN_REQUESTED", "SKIPPED", "MANUAL_CLOSED"].includes(normalized)) {
    return "warning";
  }
  if (["FAILED", "REJECTED", "CANCELLED"].includes(normalized)) return "danger";
  return "info";
}

function openEvidenceDetail(options: {
  title: string;
  subtitle?: string;
  summary?: EvidenceDetailItem[];
  timeline?: EvidenceTimelineItem[];
  sections?: EvidenceSection[];
  evidence?: string[];
  raw?: unknown;
}) {
  detailTitle.value = options.title;
  detailSubtitle.value = options.subtitle || "";
  detailSummary.value = options.summary || [];
  detailTimeline.value = options.timeline || [];
  detailSections.value = options.sections || [];
  detailEvidence.value = options.evidence || [];
  detailRaw.value = options.raw;
  detailVisible.value = true;
}

function closeEvidenceDetail() {
  detailVisible.value = false;
}

function isEmptyDetailValue(value: unknown) {
  return value === undefined || value === null || String(value).trim() === "";
}

function stringifyDetailValue(value: unknown) {
  if (isEmptyDetailValue(value)) return "-";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "-";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value);
}

function detailItem(label: string, value: unknown, options: Partial<EvidenceDetailItem> = {}) {
  return isEmptyDetailValue(value) ? [] : [{ label, value, ...options }];
}

function taskConclusionText(item: any) {
  return item.finalResult?.conclusion || item.finalResult?.resultContent || item.executionSummary;
}

function hasSectionContent(section: EvidenceSection) {
  return Boolean(
    section.items?.length
    || section.records?.length
    || section.table
    || !isEmptyDetailValue(section.text)
  );
}

function billTimeline(bill: ChargeBill): EvidenceTimelineItem[] {
  const invoices = billInvoices(bill.id);
  return [
    {
      title: "费用单创建",
      status: formatOrderStatus("CREATED"),
      time: bill.createdAt,
      description: `业务类型 ${bill.businessType || "-"}，关联业务 ${bill.businessId || bill.medicalOrderId || "-"}。`,
      type: "info"
    },
    {
      title: "支付状态",
      status: formatPaymentStatus(bill.status),
      time: bill.paidAt,
      description: `应收 ￥${amount(bill)}，实收 ￥${Number(bill.paidAmount || 0).toFixed(2)}。`,
      type: timelineType(bill.status)
    },
    ...(Number(bill.refundedAmount || 0) > 0 ? [{
      title: "退款回写",
      status: "已退款",
      description: `已退金额 ￥${Number(bill.refundedAmount || 0).toFixed(2)}，患者端费用状态同步为 ${formatPaymentStatus(bill.status)}。`,
      type: "success" as const
    }] : []),
    ...(invoices.length ? [{
      title: "发票查看",
      status: "ISSUED",
      time: invoices[0].issuedAt,
      description: `发票 ${invoices.map((invoice) => invoice.invoiceNo).join("、")}，可在患者端查看，重打由收费员端完成。`,
      type: "success" as const
    }] : [])
  ];
}

function patientBillTimeline(bill: ChargeBill): EvidenceTimelineItem[] {
  const invoices = billInvoices(bill.id);
  return [
    {
      title: "费用生成",
      status: "已生成",
      time: bill.createdAt,
      description: bill.departmentName ? `${bill.departmentName} 已生成${billTitle(bill)}。` : `${billTitle(bill)}已生成。`,
      type: "info"
    },
    {
      title: "支付状态",
      status: formatPaymentStatus(bill.status),
      time: bill.paidAt,
      description: Number(bill.paidAmount || 0) > 0
        ? `已支付 ￥${Number(bill.paidAmount || 0).toFixed(2)}。`
        : `待支付 ￥${amount(bill)}。`,
      type: timelineType(bill.status)
    },
    ...(Number(bill.refundedAmount || 0) > 0 ? [{
      title: "退款状态",
      status: "已退款",
      description: `已退款 ￥${Number(bill.refundedAmount || 0).toFixed(2)}。`,
      type: "success" as const
    }] : []),
    ...(invoices.length ? [{
      title: "发票状态",
      status: "已开具",
      time: invoices[0].issuedAt,
      description: invoiceSummary(bill),
      type: "success" as const
    }] : [])
  ];
}

function taskTimeline(item: any, typeName: string): EvidenceTimelineItem[] {
  const normalized = String(item.status || "").toUpperCase();
  return [
    {
      title: `${typeName}任务创建`,
      status: formatOrderStatus("CREATED"),
      description: `医生已开立${typeName}项目：${item.itemName || "待确认项目"}。`,
      type: "info"
    },
    {
      title: "缴费与执行",
      status: formatOrderStatus(item.status) || item.status,
      description: item.executionSummary || "当前状态来自后端任务回显。",
      type: timelineType(normalized)
    },
    ...(item.finalResult ? [{
      title: "结果回流",
      status: formatOrderStatus("FINAL_RESULT_CONFIRMED"),
      description: item.finalResult.conclusion || item.finalResult.resultContent || "最终结果已回流医生端和患者端。",
      type: "success" as const
    }] : [])
  ];
}

function prescriptionTimeline(item: PrescriptionRecord): EvidenceTimelineItem[] {
  const paymentStatus = item.payment?.paymentStatus || (item.chargeBillId ? item.status : undefined);
  return [
    {
      title: "处方开立",
      status: formatOrderStatus(item.status) || item.status,
      description: `医生已确认处方，总金额 ￥${Number(item.totalAmount || 0).toFixed(2)}。`,
      type: timelineType(item.status)
    },
    ...(item.aiReview ? [{
      title: "AI 药事审核",
      status: formatOrderStatus(item.aiReview.reviewStatus) || item.aiReview.reviewStatus,
      time: formatDateTime(item.aiReview.reviewedAt || item.aiReview.boundAt),
      description: item.aiReview.medicationSuggestions || item.aiReview.interactionWarnings || "AI 审核记录已绑定。",
      type: timelineType(item.aiReview.reviewStatus)
    }] : []),
    ...(item.chargeBillId ? [{
      title: "费用关联",
      status: formatPaymentStatus(paymentStatus),
      time: formatDateTime(item.payment?.paidAt),
      description: `处方费用已同步，已付 ￥${Number(item.payment?.paidAmount || 0).toFixed(2)}。`,
      type: timelineType(paymentStatus)
    }] : []),
    ...(item.payment?.refundStatus && item.payment.refundStatus !== "NONE" ? [{
      title: "退费回写",
      status: formatOrderStatus(item.payment.refundStatus) || item.payment.refundStatus,
      time: formatDateTime(item.payment.refundedAt),
      description: `处方退费状态已同步，已退 ￥${Number(item.payment.refundedAmount || 0).toFixed(2)}。`,
      type: timelineType(item.payment.refundStatus)
    }] : [])
  ];
}

function dispenseTimeline(item: DispenseOrder): EvidenceTimelineItem[] {
  return [
    {
      title: "取药任务生成",
      status: formatOrderStatus("CREATED"),
      description: "药房已接收到处方取药任务。",
      type: "info"
    },
    ...(item.paidAt ? [{
      title: "支付确认",
      status: formatPaymentStatus("PAID"),
      time: formatDateTime(item.paidAt),
      description: `处方费用已支付，金额 ￥${Number(item.paidAmount || 0).toFixed(2)}。`,
      type: "success" as const
    }] : []),
    ...(item.preparedAt ? [{
      title: "药房备药",
      status: formatOrderStatus("PREPARED"),
      time: formatDateTime(item.preparedAt),
      description: "药房已完成备药。",
      type: "info" as const
    }] : []),
    {
      title: "发药状态",
      status: formatOrderStatus(item.status) || item.status,
      time: formatDateTime(item.dispensedAt),
      description: item.remarks || "药房发药状态已同步。",
      type: timelineType(item.status)
    },
    ...(item.returnStatus && item.returnStatus !== "NONE" ? [{
      title: "退药状态",
      status: formatOrderStatus(item.returnStatus) || item.returnStatus,
      description: "退药由药房申请、收费退款终态驱动，患者端同步展示。",
      type: timelineType(item.returnStatus)
    }] : [])
  ];
}

function openBillDetail(bill: ChargeBill) {
  currentBillDetail.value = bill;
  billDetailVisible.value = true;
}

function closeBillDetail() {
  billDetailVisible.value = false;
}

function openTaskDetail(item: any, typeName: string) {
  openEvidenceDetail({
    title: `${typeName}详情`,
    subtitle: "任务详情、执行摘要和结果回流证据",
    summary: [
      { label: "患者", value: item.patientName || workflow.patient.realName },
      { label: "项目", value: item.itemName, span: 2 },
      { label: "状态", value: formatOrderStatus(item.status) || item.status, tagType: timelineType(item.status) as any }
    ],
    timeline: taskTimeline(item, typeName),
    sections: [
      {
        title: "执行与结果明细",
        items: [
          { label: "执行摘要", value: item.executionSummary, span: 2 },
          { label: "结论", value: taskConclusionText(item), span: 2 }
        ],
        text: item.finalResult?.resultContent
      }
    ],
    raw: item
  });
}

function openPrescriptionDetail(item: PrescriptionRecord) {
  const statusText = formatOrderStatus(item.status) || item.status;
  const paymentText = prescriptionPaymentText(item);
  const summary: EvidenceDetailItem[] = [
    { label: "状态", value: statusText, tagType: timelineType(item.status) as any },
    ...(paymentText && paymentText !== statusText ? [{ label: "支付状态", value: paymentText, tagType: prescriptionPaymentTag(item) as any }] : []),
    { label: "总金额", value: `￥${Number(item.totalAmount || 0).toFixed(2)}` },
    ...detailItem("撤回原因", item.withdrawReason, { span: 2 }),
    ...detailItem("人工覆盖原因", item.manualOverrideReason, { span: 2 })
  ];
  const aiEvidenceItems: EvidenceDetailItem[] = [
    { label: "风险等级", value: formatRiskLevel(item.aiReview?.riskLevel) },
    { label: "相互作用", value: item.aiReview?.interactionWarnings, span: 2 },
    { label: "用药建议", value: item.aiReview?.medicationSuggestions, span: 2 },
    ...(item.payment?.refundStatus && item.payment.refundStatus !== "NONE"
      ? [{ label: "退费状态", value: formatOrderStatus(item.payment.refundStatus) || item.payment.refundStatus, span: 2 }]
      : [])
  ];
  openEvidenceDetail({
    title: "处方详情",
    subtitle: "处方明细、药事审核、缴费和退费证据",
    summary,
    timeline: prescriptionTimeline(item),
    sections: [
      {
        title: "药品明细",
        table: {
          title: "药品明细",
          rows: (item.items || []).map((row: any) => ({
            ...row,
            quantityDisplay: `${row.quantity ?? 0}${Number(row.drugId) >= 1101 && Number(row.drugId) <= 1116 ? " 袋" : ""}`
          })) as any[],
          columns: [
            { prop: "drugName", label: "药品" },
            { prop: "dosage", label: "规格/剂量" },
            { prop: "usageMethod", label: "用法" },
            { prop: "frequency", label: "频次" },
            { prop: "quantityDisplay", label: "数量/单位", width: 100 },
            { prop: "amount", label: "金额", width: 100 },
            { prop: "remarks", label: "备注" }
          ],
          emptyText: "暂无处方药品明细"
        }
      },
      {
        title: "AI 与支付证据",
        items: aiEvidenceItems
      }
    ],
    raw: item
  });
}

function openDispenseDetail(item: DispenseOrder) {
  openEvidenceDetail({
    title: "取药详情",
    subtitle: "取药、退药、退款和药品明细证据",
    summary: [
      { label: "患者", value: item.patientName || workflow.patient.realName },
      { label: "金额", value: `￥${Number(item.paidAmount || 0).toFixed(2)}` },
      { label: "发药状态", value: formatOrderStatus(item.status) || item.status, tagType: dispenseTagType(item) as any },
      { label: "退药状态", value: formatOrderStatus(item.returnStatus) || item.returnStatus || "无", tagType: dispenseTagType(item) as any }
    ],
    timeline: dispenseTimeline(item),
    sections: [{
      title: "发药药品明细",
      table: {
        title: "发药药品明细",
        rows: (item.items || []).map((row: any) => ({
          ...row,
          quantityDisplay: `${row.quantity ?? 0}${Number(row.drugId) >= 1101 && Number(row.drugId) <= 1116 ? " 袋" : ""}`
        })) as any[],
        columns: [
          { prop: "drugName", label: "药品" },
          { prop: "dosage", label: "规格/剂量" },
          { prop: "usageMethod", label: "用法" },
          { prop: "frequency", label: "频次" },
          { prop: "quantityDisplay", label: "数量/单位", width: 100 },
          { prop: "amount", label: "金额", width: 100 },
          { prop: "remarks", label: "备注" }
        ],
        emptyText: "暂无发药明细"
      }
    }],
    raw: item
  });
}

function isTerminalRecordTask(item: any, terminalStatuses: string[]) {
  return terminalStatuses.includes(String(item?.status || "").toUpperCase());
}

function terminalTaskRecord(prefix: string, tasks: any[], fallbackName: string, terminalStatuses: string[]) {
  const terminalTasks = tasks.filter((task) => isTerminalRecordTask(task, terminalStatuses));
  return terminalTasks.length
    ? `${prefix}：${terminalTasks.map((task) => `${task.itemName || fallbackName} ${formatOrderStatus(task.status) || task.status}`).join("，")}`
    : "";
}

function openRecordDetail(item: any) {
  const archivedRecord = String(item.status || "").toUpperCase() === "ARCHIVED";
  const sections: EvidenceSection[] = [
    {
      title: "病历正文",
      items: [
        { label: "主诉", value: item.chiefComplaint, span: 2 },
        { label: "现病史", value: sanitizePatientText(item.presentIllness || item.medicalRecordContent || item.content), span: 2 },
        { label: "既往史", value: sanitizePatientText(item.pastHistory), span: 2 },
        { label: "体格检查", value: sanitizePatientText(item.physicalExam), span: 2 },
        { label: "诊断结论", value: sanitizePatientText(item.diagnosis || item.diagnosisName), span: 2 }
      ]
    },
    {
      title: "检查检验与处置摘要",
      items: [
        { label: "辅助检查摘要", value: sanitizePatientText(item.auxiliaryExamSummary), span: 2 },
        { label: "处置/用药摘要", value: sanitizePatientText(item.treatmentSummary), span: 2 },
        { label: "治疗意见", value: sanitizePatientText(item.treatmentAdvice), span: 2 }
      ],
      records: [
        terminalTaskRecord("检查", workflow.examTasks, "检查项目", ["FINAL_RESULT_CONFIRMED"]),
        terminalTaskRecord("检验", workflow.labTasks, "检验项目", ["FINAL_RESULT_CONFIRMED"]),
        terminalTaskRecord("处置", workflow.treatmentTasks, "处置项目", ["COMPLETED"]),
        terminalTaskRecord("取药", workflow.dispenseOrders, "发药单", ["DISPENSED", "RETURNED", "PARTIAL_RETURNED"])
      ].filter(Boolean)
    }
  ];
  openEvidenceDetail({
    title: "电子病历详情",
    subtitle: "电子病历详情、诊断记录和归档证据",
    summary: [
      { label: "患者", value: item.patientName || workflow.patient.realName },
      { label: "状态", value: formatOrderStatus(item.status) || item.status, tagType: timelineType(item.status) as any },
      { label: "确认时间", value: formatDateTime(item.confirmedAt) || "-" },
      { label: "主诉", value: item.chiefComplaint, span: 2 },
      { label: "诊断", value: item.diagnosis || item.diagnosisName, span: 2 }
    ],
    timeline: [
      { title: "医生确认", status: formatOrderStatus("CONFIRMED"), time: formatDateTime(item.confirmedAt || item.createdAt), description: item.draftId ? "AI 草稿经医生编辑确认。" : "医生人工确认正式病历。", type: "info" },
      {
        title: archivedRecord ? "病历归档" : "归档状态",
        status: archivedRecord ? "已归档" : "未归档",
        time: archivedRecord ? formatDateTime(item.archivedAt || item.updatedAt) : undefined,
        description: archivedRecord ? "患者端已可查看归档病历。" : "正式病历已确认，待医生完成归档材料检查。",
        type: archivedRecord ? "success" : "warning"
      }
    ],
    sections,
    raw: item
  });
}

function openVisitDetail(item: any) {
  openEvidenceDetail({
    title: "就诊详情",
    subtitle: "就诊状态、医嘱数量和归档可见性证据",
    summary: [
      { label: "患者", value: item.patientName || workflow.patient.realName },
      { label: "科室", value: item.departmentName },
      { label: "医生", value: item.doctorName },
      { label: "日期", value: formatDate(item.appointmentDate) || item.appointmentDate },
      { label: "状态", value: formatOrderStatus(item.status) || item.status, tagType: timelineType(item.status) as any },
      { label: "初诊", value: item.hasInitialConsultation },
      { label: "诊断记录", value: `${item.diagnosisCount || 0} 条` },
      { label: "医嘱记录", value: `${item.orderCount || 0} 条` }
    ],
    timeline: [
      { title: "接诊建档", status: formatOrderStatus("IN_CONSULTATION"), description: "医生已接诊并建立本次就诊记录。", type: "info" },
      { title: "诊疗推进", status: formatOrderStatus(item.status) || item.status, description: `诊断 ${item.diagnosisCount || 0} 条，医嘱 ${item.orderCount || 0} 条。`, type: timelineType(item.status) },
      ...(String(item.status).toUpperCase() === "ARCHIVED" ? [{ title: "病历归档", status: formatOrderStatus("ARCHIVED"), description: "患者端已可查看归档病历。", type: "success" as const }] : [])
    ],
    raw: item
  });
}

function prescriptionPaymentText(item: PrescriptionRecord) {
  return formatPaymentStatus(item.payment?.paymentStatus || (item.chargeBillId ? item.status : undefined));
}

function prescriptionPaymentTag(item: PrescriptionRecord) {
  const status = item.payment?.paymentStatus || item.status;
  return status === "PAID" ? "success" : status === "UNPAID" ? "warning" : "info";
}

function dispenseTagType(item: DispenseOrder) {
  if (item.returnStatus === "MANUAL_REQUIRED") return "warning";
  if (item.returnStatus === "RETURNED") return "info";
  if (item.returnStatus === "RETURN_REQUESTED") return "warning";
  if (["REJECTED", "FAILED", "MANUAL_CLOSED"].includes(String(item.returnStatus || ""))) return "danger";
  return item.status === "DISPENSED" ? "success" : "warning";
}

function registrationStatusText(item: any) {
  if (item.compensationStatus === "PENDING") {
    return item.compensationAction === "CANCEL_UNPAID_CHARGE_BILL" ? "取消处理中" : "补偿处理中";
  }
  // 当前就诊已经有明确的检查/取药阶段时，用真实临床进度覆盖原始挂号队列状态。
  if (item?.id === currentRegistration.value?.id && currentClinicalPhaseLabel.value) {
    return currentClinicalPhaseLabel.value;
  }
  return formatOrderStatus(item.status) || item.status;
}

function visitDisplayTitle(item: any) {
  const date = formatDate(item.appointmentDate);
  return date ? `${date} 就诊记录` : "就诊记录";
}

function recordDisplayTitle(item: any) {
  const recordNo = String(item.recordNo || "").trim();
  if (recordNo && !isSystemNo(recordNo)) return recordNo;
  return "电子病历";
}

function formatNotificationContent(content?: string) {
  if (!content) return "暂无通知详情";
  return sanitizePatientText(content);
}

function canCancelRegistration(item: any) {
  const status = String(item.status || "").toUpperCase();
  return item.paymentStatus !== "PAID"
    && item.compensationStatus !== "PENDING"
    && CANCELLABLE_REGISTRATION_STATUSES.has(status);
}

function canRequestPaidRegistrationRefund(item: any) {
  const status = String(item.status || "").toUpperCase();
  return item.paymentStatus === "PAID"
    && !TERMINAL_REGISTRATION_STATUSES.has(status)
    && !["IN_CONSULTATION", "CALLED", "WAITING", "SKIPPED"].includes(status);
}

function formatUrgency(status?: string) {
  const map: Record<string, string> = {
    LOW: "低",
    MEDIUM: "中",
    HIGH: "高"
  };
  return map[status || ""] || status || "待评估";
}

/** 当前挂号已经进入检查/取药阶段时，候诊页的导航按钮不应再把患者导回诊室。 */
function isCurrentCareRegistration(item: any) {
  return Boolean(item?.id && item.id === currentRegistration.value?.id && currentClinicalPhaseLabel.value);
}

function registrationNavigationLabel(item: any) {
  return isCurrentCareRegistration(item) ? "导航去下一步" : "导航去诊室";
}

function openRegistrationNavigation(item: any) {
  if (isCurrentCareRegistration(item)) {
    openNavigation();
    return;
  }
  openNavigation({ departmentName: item.departmentName });
}

async function handleAgentRegistered() {
  await refreshAll();
  activeTab.value = "register";
}

/** AI 导诊给出推荐科室后：立即更新分诊结论与 3D 导航，再回读后端持久化的结果补齐推荐医生。 */
function handleAgentTriageUpdated(payload: Record<string, any>) {
  workflow.applyAgentTriage(payload);
  if (!payload?.restored) {
    void workflow.refreshPatientPreConsultation().catch(() => undefined);
  }
}

/** 患者开启新问诊：清掉上一轮分诊结论，后续由新一轮对话重新生成。 */
function handleAgentTriageReset() {
  workflow.clearAgentTriage();
}

function selectSchedule(schedule: ScheduleItem) {
  workflow.selectedSchedule = schedule;
  ElMessage.success("已选择可挂号排班");
}

async function refreshAll() {
  refreshing.value = true;
  try {
    if (auth.role === "PATIENT" && auth.token && !workflow.patientToken) {
      workflow.syncPatientSession(auth.token);
    }
    await Promise.allSettled([
      workflow.refreshPatientDashboard(),
      notifications.loadLatest(20, workflow.patientToken || (auth.role === "PATIENT" ? auth.token : undefined))
    ]);
  } finally {
    refreshing.value = false;
  }
}

async function withPatientAction<T>(key: string, action: () => Promise<T>): Promise<T | undefined> {
  if (patientAction.value || workflow.busy) {
    ElMessage.warning("患者端操作正在处理中，请勿重复提交");
    return undefined;
  }
  patientAction.value = key;
  try {
    return await action();
  } catch (error) {
    if (error === "cancel") return undefined;
    const message = error instanceof Error && error.message ? error.message : "操作失败";
    ElMessage.error(message);
    return undefined;
  } finally {
    patientAction.value = "";
  }
}

async function runTriage() {
  await withPatientAction("triage", async () => {
    await workflow.triageConsult({ ...triageForm });
    await wait(10000);
    await workflow.loadSchedules();
    activeTab.value = "register";
  });
}

async function loadSchedules(doctorProfileId?: number) {
  await workflow.loadSchedules(true, doctorProfileId);
  activeTab.value = "register";
}

async function createRegistration() {
  if (!workflow.selectedSchedule) {
    ElMessage.warning("请先选择可用排班");
    return;
  }
  await withPatientAction("registration", async () => {
    await ElMessageBox.confirm(
      `确认线上挂号？\n号源：${selectedScheduleText.value}\n挂号后需完成缴费才能进入候诊队列。`,
      "确认线上挂号",
      { type: "warning", confirmButtonText: "确认挂号", cancelButtonText: "取消" }
    );
    await workflow.createRegistration();
    await workflow.refreshPatientDashboard();
    activeTab.value = "queue";
  });
}

async function payBill(bill: ChargeBill) {
  await withPatientAction(`pay-${bill.id}`, async () => {
    await ElMessageBox.confirm(`确认支付 ${billTitle(bill)} ￥${amount(bill)}？`, "确认支付", {
      type: "warning",
      confirmButtonText: "确认支付",
      cancelButtonText: "取消"
    });
    await workflow.payBill(bill, true);
    await workflow.refreshPatientDashboard();
  });
}

async function cancelRegistration(item: any) {
  if (item.paymentStatus === "PAID") {
    ElMessage.warning("已支付挂号需到收费员端发起退号退费");
    return;
  }
  await withPatientAction(`cancel-registration-${item.id}`, async () => {
    const result = await ElMessageBox.prompt("请输入取消原因", "取消挂号原因", {
      inputValue: "患者计划调整，取消未支付挂号。",
      inputPattern: /\S{4,}/,
      inputErrorMessage: "请填写至少 4 个字符的取消原因",
      confirmButtonText: "继续确认",
      cancelButtonText: "返回"
    });
    await ElMessageBox.confirm(
      `确认取消 ${item.departmentName} ${item.appointmentDate} 的挂号？\n原因：${result.value.trim()}`,
      "取消挂号终态确认",
      { type: "warning", confirmButtonText: "确认取消", cancelButtonText: "返回" }
    );
    await workflow.cancelPatientRegistration(item, result.value.trim());
    await workflow.refreshPatientDashboard();
  });
}

/** 患者从铃铛进入通知区即视为已查看：滚动定位前把当前已加载的未读通知标记为已读，失败静默保留未读。 */
let markingNotificationsRead = false;

async function markNotificationsReadOnEnter() {
  if (markingNotificationsRead) return;
  markingNotificationsRead = true;
  try {
    await notifications.markAllRead(workflow.patientToken || (auth.role === "PATIENT" ? auth.token : undefined));
  } catch {
    // 标记已读失败不阻塞滚动与消息展示，未读状态保持原样，下次进入会再次尝试。
  } finally {
    markingNotificationsRead = false;
  }
}

async function syncRouteTab() {
  const targetTab = String(route.query.patientTab || "");
  if (targetTab === "nav") {
    openNavigation();
  } else if (targetTab && PORTAL_TAB_KEYS.includes(targetTab)) {
    activeTab.value = targetTab;
    tabGroup.value = groupForPortalTab(targetTab);
  }
  await nextTick();
  if (route.query.patientSection === "notifications") {
    await markNotificationsReadOnEnter();
    document.querySelector("#patient-notifications")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
}

// 底部 TabBar 与中部页签保持单向同步，避免两组状态各自为政。
watch(tabGroup, (group) => {
  if (group === "record" && activeTab.value !== "record") {
    activeTab.value = "record";
  } else if (group === "visit" && activeTab.value === "record") {
    activeTab.value = "register";
  }
});

watch(activeTab, (tab) => {
  if (tabGroup.value !== "home") {
    tabGroup.value = groupForPortalTab(tab);
  }
});

onMounted(async () => {
  await refreshAll();
  await syncRouteTab();
});

watch(() => [route.query.patientTab, route.query.patientSection, route.query.notificationAt], () => {
  syncRouteTab();
});

let lastActiveNavRegId: number | null | undefined;
let lastActiveNavVisitCaseId: number | null | undefined;

watch(
  () => [workflow.patient.patientId, activeNavRegistrationId.value, activeNavVisitCaseId.value] as const,
  ([nextPatientId, nextRegId, nextVisitCaseId], [prevPatientId, prevRegId, prevVisitCaseId]) => {
    if (nextPatientId !== prevPatientId) {
      lastActiveNavRegId = nextRegId;
      lastActiveNavVisitCaseId = nextVisitCaseId;
      lastCompanionBroadcastKey = "";
      resetNavProgress();
      return;
    }
    const visitCleared =
      (prevRegId != null && nextRegId == null) ||
      (prevVisitCaseId != null && nextVisitCaseId == null);
    const visitSwitched =
      (nextRegId != null && lastActiveNavRegId != null && nextRegId !== lastActiveNavRegId) ||
      (nextVisitCaseId != null && lastActiveNavVisitCaseId != null && nextVisitCaseId !== lastActiveNavVisitCaseId);
    if (visitCleared || visitSwitched) {
      lastCompanionBroadcastKey = "";
      navState.completedNodeIds = [];
      navState.currentNodeId = "f1_entrance";
    }
    if (nextRegId != null) lastActiveNavRegId = nextRegId;
    if (nextVisitCaseId != null) lastActiveNavVisitCaseId = nextVisitCaseId;
  }
);

watch(activeTab, (tab) => {
  if (tab === "register" && !currentRegistration.value && !workflow.schedules.length && !workflow.busy) {
    loadSchedules();
  }
});

onBeforeUnmount(() => {
  closeNavigation();
  if (companionBroadcastTimer) {
    clearTimeout(companionBroadcastTimer);
    companionBroadcastTimer = null;
  }
});

  return {
    computed,
    nextTick,
    onBeforeUnmount,
    onMounted,
    reactive,
    ref,
    watch,
    useRoute,
    ElMessage,
    ElMessageBox,
    Bell,
    Calendar,
    ChatDotRound,
    CircleCheck,
    Close,
    Document,
    FirstAidKit,
    Location,
    Refresh,
    Tickets,
    Wallet,
    useAuthStore,
    useNotificationStore,
    useWorkflowStore,
    buildPatientJourney,
    journeySignature,
    resolveActiveVisitCaseId,
    floorLabel,
    NAV_NODE_MAP,
    useHospitalNavigation,
    getOrCreateSyncCode,
    navLiveSnapshot,
    writeCompanionSnapshot,
    groupForPortalTab,
    patientTabGroup,
    useVisitCode,
    auth,
    route,
    notifications,
    workflow,
    navState,
    openNavigation,
    clearFocus,
    closeNavigation,
    resetNavProgress,
    activeTab,
    tabGroup,
    showLegacyTriageForm,
    openCareGroup,
    careGroups,
    tabsAnchorRef,
    refreshing,
    patientAction,
    detailVisible,
    detailTitle,
    detailSubtitle,
    detailSummary,
    detailTimeline,
    detailSections,
    detailEvidence,
    detailRaw,
    billDetailVisible,
    currentBillDetail,
    showVisitCode,
    visitCodeUrl,
    visitDisplayCode,
    MOBILE_PHONE_PATTERN,
    triageForm,
    unpaidBills,
    paidBills,
    hasArchivedRecord,
    activeNavVisitCaseId,
    activeNavRegistrationId,
    navJourney,
    navNextDestination,
    navNextAction,
    COMPANION_BROADCAST_DEBOUNCE_MS,
    companionBroadcastTimer,
    lastCompanionBroadcastKey,
    companionNowLabel,
    fallbackCompanionEtaMinutes,
    buildLiveCompanionSnapshot,
    liveCompanionSnapshot,
    scrollToTabs,
    handleNavJumpTab,
    recommendedDoctors,
    triageDepartmentName,
    hasTriageRecommendation,
    recommendedDoctorsText,
    triageStatusText,
    patientTriageText,
    triageReasonText,
    registrationPaymentText,
    hasCareTasks,
    careTaskCount,
    selectedScheduleText,
    currentRegistration,
    currentRegistrationStatus,
    currentClinicalPhaseLabel,
    currentRegistrationText,
    currentQueueTicketId,
    currentQueueTicket,
    TERMINAL_REGISTRATION_STATUSES,
    CANCELLABLE_REGISTRATION_STATUSES,
    completedRegistrationStatuses,
    wait,
    nextStepTitle,
    nextStepDescription,
    todoItems,
    registrationSteps,
    quotaStatus,
    journeyStages,
    journeyHasProgress,
    PORTAL_TAB_KEYS,
    portalActions,
    primaryActions,
    secondaryActions,
    handlePortalAction,
    amount,
    billTitle,
    billDisplayTitle,
    billInvoices,
    invoiceSummary,
    billCardSubtitle,
    formatDateTime,
    formatDate,
    sanitizePatientText,
    formatTimeSlot,
    formatPaymentStatus,
    isSystemNo,
    formatOrderStatus,
    formatRiskLevel,
    formatDispenseStatus,
    billTagType,
    timelineType,
    openEvidenceDetail,
    closeEvidenceDetail,
    isEmptyDetailValue,
    stringifyDetailValue,
    detailItem,
    taskConclusionText,
    hasSectionContent,
    billTimeline,
    patientBillTimeline,
    taskTimeline,
    prescriptionTimeline,
    dispenseTimeline,
    openBillDetail,
    closeBillDetail,
    openTaskDetail,
    openPrescriptionDetail,
    openDispenseDetail,
    isTerminalRecordTask,
    terminalTaskRecord,
    openRecordDetail,
    openVisitDetail,
    prescriptionPaymentText,
    prescriptionPaymentTag,
    dispenseTagType,
    registrationStatusText,
    isCurrentCareRegistration,
    registrationNavigationLabel,
    openRegistrationNavigation,
    visitDisplayTitle,
    recordDisplayTitle,
    formatNotificationContent,
    canCancelRegistration,
    canRequestPaidRegistrationRefund,
    formatUrgency,
    handleAgentRegistered,
    handleAgentTriageUpdated,
    handleAgentTriageReset,
    selectSchedule,
    refreshAll,
    withPatientAction,
    runTriage,
    loadSchedules,
    createRegistration,
    payBill,
    cancelRegistration,
    syncRouteTab,
    lastActiveNavRegId,
    lastActiveNavVisitCaseId
  };
}

export type PatientPortalContext = ReturnType<typeof usePatientPortal>;
