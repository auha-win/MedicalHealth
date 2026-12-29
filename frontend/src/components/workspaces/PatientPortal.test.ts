import { flushPromises, mount } from "@vue/test-utils";
import ElementPlus from "element-plus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import { nextTick } from "vue";
import PatientPortal from "./PatientPortal.vue";
import { useWorkflowStore } from "../../stores/workflow";
import { useNotificationStore } from "../../stores/notification";
import { patientTabGroup } from "../../utils/patientTab";
import type { MedicalTask, RegistrationRecord, VisitOverview } from "../../types";

vi.mock("vue-router", () => ({
  useRoute: () => ({ query: {} })
}));

vi.mock("../ai/TriageAgentPanel.vue", () => ({
  default: { name: "TriageAgentPanelStub", template: "<div class='triage-stub'>AI导诊桩</div>" }
}));

function mountPortal() {
  const pinia = createPinia();
  setActivePinia(pinia);
  const workflow = useWorkflowStore();
  vi.spyOn(workflow, "refreshPatientDashboard").mockResolvedValue(undefined as never);
  vi.spyOn(workflow, "loadSchedules").mockResolvedValue(undefined as never);
  const notifications = useNotificationStore();
  vi.spyOn(notifications, "loadLatest").mockResolvedValue(undefined as never);

  const wrapper = mount(PatientPortal, {
    global: {
      plugins: [pinia, ElementPlus],
      stubs: { teleport: true }
    }
  });
  return { wrapper, pinia, workflow };
}

describe("PatientPortal componentized shell", () => {
  beforeEach(() => {
    localStorage.clear();
    patientTabGroup.value = "home";
    if (!HTMLElement.prototype.scrollIntoView) {
      HTMLElement.prototype.scrollIntoView = vi.fn();
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("renders the home overview and switches to the billing tab through the portal context", async () => {
    const { wrapper } = mountPortal();
    await flushPromises();
    expect(wrapper.text()).toContain("智慧云医院电子就诊卡");
    expect(wrapper.text()).toContain("病历号");

    const billing = wrapper.findAll(".action-grid button").find((btn) => btn.text().includes("门诊缴费"));
    expect(billing).toBeTruthy();
    await billing!.trigger("click");
    await nextTick();
    await flushPromises();

    expect(wrapper.text()).toContain("缴费与发票状态");
    expect(wrapper.text()).toContain("暂无费用记录");
    wrapper.unmount();
  });

  it("shows the check stage instead of waiting once the doctor has ordered exams", async () => {
    const { wrapper, workflow } = mountPortal();
    const registration: RegistrationRecord = {
      id: 1023,
      registrationNo: "REG-TEST-1023",
      patientId: 1023,
      scheduleId: 1,
      departmentId: 1,
      departmentName: "内科",
      doctorProfileId: 1,
      doctorStaffId: 1,
      doctorName: "王医生",
      doctorTitle: "主治医师",
      appointmentDate: "2026-12-26",
      timeSlot: "MORNING",
      registrationFee: 25,
      status: "WAITING",
      paymentStatus: "PAID",
      queueTicketId: 1021
    };
    const task = (id: number, itemName: string, taskType: MedicalTask["taskType"]): MedicalTask => ({
      id,
      visitCaseId: 80111,
      itemName,
      taskType,
      status: "CREATED"
    });
    const overview: VisitOverview = {
      visitCaseId: 80111,
      visitNo: "VIS-TEST-80111",
      registrationId: 1023,
      patientId: 1023,
      patientName: "张三",
      departmentId: 1,
      departmentName: "内科",
      doctorProfileId: 1,
      doctorName: "王医生",
      appointmentDate: "2026-12-26",
      status: "ORDER_CONFIRMED",
      hasInitialConsultation: false,
      diagnosisCount: 0,
      orderCount: 4
    };
    workflow.patient = { ...workflow.patient, realName: "张三", patientId: 1023, recordNo: "P202612251932156CE4D650" };
    workflow.registration = registration;
    workflow.registrations = [registration];
    workflow.visitOverviews = [overview];
    workflow.examTasks = [
      task(1017, "胸部CT平扫", "EXAMINATION"),
      task(1018, "十二导联心电图", "EXAMINATION"),
      task(1019, "腹部超声", "EXAMINATION")
    ];
    workflow.labTasks = [task(1020, "血常规", "LAB_TEST")];
    await flushPromises();

    // The raw registration is still WAITING, but the active encounter has clear
    // check stops: both the todo list and the registration card should say so.
    const todo = wrapper.find(".todo-strip");
    expect(todo.text()).toContain("4 项检查待执行");
    expect(todo.text()).not.toContain("待就诊");

    const register = wrapper.findAll(".action-grid button").find((btn) => btn.text().includes("预约挂号"));
    expect(register).toBeTruthy();
    await register!.trigger("click");
    await flushPromises();

    const currentRegistration = wrapper.find(".selected-line-highlight");
    expect(currentRegistration.text()).toContain("待检查");
    expect(currentRegistration.text()).not.toContain("候诊中");

    const queueTab = wrapper.findAll(".el-tabs__item").find((item) => item.text().includes("候诊"));
    expect(queueTab).toBeTruthy();
    await queueTab!.trigger("click");
    await flushPromises();

    const regCard = wrapper.find(".reg-card");
    expect(regCard.text()).toContain("待检查");
    expect(regCard.text()).not.toContain("候诊中");
    expect(regCard.text()).toContain("导航去下一步");
    expect(wrapper.find(".next-step-label").text()).toBe("前往检查");
    wrapper.unmount();
  });
});
