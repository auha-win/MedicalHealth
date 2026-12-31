import { flushPromises, mount } from "@vue/test-utils";
import ElementPlus, { ElMessageBox } from "element-plus";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiAgentResponse } from "../../types";
import { aiAgentApi, patientApi } from "../../api/services";
import TriageAgentPanel from "./TriageAgentPanel.vue";

vi.mock("../../api/services", () => ({
  aiAgentApi: {
    triageChat: vi.fn(),
    triageConfirm: vi.fn()
  },
  patientApi: {
    info: vi.fn(),
    preConsultation: vi.fn()
  }
}));

const chat = vi.mocked(aiAgentApi.triageChat);
const confirm = vi.mocked(aiAgentApi.triageConfirm);
const info = vi.mocked(patientApi.info);
const preConsultation = vi.mocked(patientApi.preConsultation);

const pendingAction = {
  pendingActionId: "pa-triage-1",
  confirmationToken: "token-triage-1",
  actionType: "CREATE_REGISTRATION" as const,
  expiresAt: "2026-12-25T23:00:00",
  payloadSummary: "CREATE_REGISTRATION scheduleId=3001 department=呼吸内科 doctor=李医生"
};

const triageChatResponse: AiAgentResponse = {
  recordId: 88,
  scenario: "TRIAGE_AGENT",
  stage: "TRIAGE_CHAT",
  reply: "建议就诊科室：呼吸内科，可挂号李医生。",
  mode: "SPRING_AI",
  toolCalls: [
    { toolName: "listDepartments", argumentsSummary: "{}", resultSummary: "{\"count\":1}", success: true, durationMs: 8 }
  ],
  ragHits: [],
  structuredData: {
    preConsultationSessionId: 1029,
    extractedInfo: { chiefComplaint: "咳嗽", duration: "2天", allergyHistory: "无青霉素过敏" },
    followUpQuestions: ["是否伴有发热？"],
    recommendedDepartments: [{ departmentId: 101, departmentName: "呼吸内科", reason: "咳嗽" }],
    availableSchedules: [
      {
        scheduleId: 3001,
        doctorName: "李医生",
        departmentName: "呼吸内科",
        scheduleDate: "2026-12-26",
        timeSlot: "MORNING",
        remainingQuota: 12,
        registrationFee: 15
      }
    ]
  },
  pendingAction
};

async function mountPanel(props: { token?: string; showTrace?: boolean } = {}) {
  return mount(TriageAgentPanel, {
    props,
    global: { plugins: [ElementPlus] }
  });
}

async function sendMessage(wrapper: Awaited<ReturnType<typeof mountPanel>>, message: string) {
  await wrapper.findAll("textarea")[0]!.setValue(message);
  const send = wrapper.findAll("button").find((button) => button.text().trim() === "发送问诊")!;
  expect(send).toBeTruthy();
  await send.trigger("click");
  await flushPromises();
}

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("TriageAgentPanel 患者端 AI 导诊交互", () => {
  it("发送主诉后展示真实推荐科室、排班和追问，追问标签只填入引导语不直接发送", async () => {
    chat.mockResolvedValueOnce(triageChatResponse);
    const wrapper = await mountPanel();
    await flushPromises();
    await sendMessage(wrapper, "咳嗽两天，无青霉素过敏");

    expect(chat).toHaveBeenCalledWith(expect.objectContaining({ message: "咳嗽两天，无青霉素过敏" }), undefined);
    expect(wrapper.text()).toContain("呼吸内科");
    expect(wrapper.text()).toContain("李医生");
    expect(wrapper.text()).toContain("主诉：咳嗽");
    expect(wrapper.text()).toContain("过敏史：无青霉素过敏");
    expect(wrapper.text()).toContain("是否伴有发热？");
    // 患者端默认不展示 Tool Calling 内部轨迹
    expect(wrapper.text()).not.toContain("工具调用");

    // transition 组件在测试环境渲染为 transition-stub，真实点击落在内层 el-tag 上
    const chip = wrapper.findAll(".followup-chip .el-tag")[0]!;
    await chip.trigger("click");
    await flushPromises();
    expect((wrapper.findAll("textarea")[0]!.element as HTMLTextAreaElement).value).toBe("关于“是否伴有发热？”：");
    expect(chat).toHaveBeenCalledTimes(1);
    wrapper.unmount();
  });

  it("确认挂号携带一次性待办并发出 registered，展示挂号单号与待缴费状态", async () => {
    chat.mockResolvedValueOnce(triageChatResponse);
    confirm.mockResolvedValueOnce({
      ...triageChatResponse,
      recordId: 89,
      stage: "TRIAGE_CONFIRMED",
      reply: "挂号已成功创建，请及时缴费。",
      pendingAction: null,
      structuredData: {
        registrationId: 9001,
        registrationNo: "REG2026122500009001",
        status: "WAITING_PAYMENT",
        registrationFee: 15
      }
    });
    const messageBox = vi.spyOn(ElMessageBox, "confirm").mockResolvedValue("confirm" as never);
    const wrapper = await mountPanel();
    await flushPromises();
    await sendMessage(wrapper, "咳嗽两天");

    expect(wrapper.text()).toContain("待确认挂号信息");
    // 确认卡只展示中文标签与取值，不再出现 CREATE_REGISTRATION / scheduleId= 这类内部字段名
    expect(wrapper.text()).toContain("就诊科室");
    expect(wrapper.text()).toContain("出诊时段");
    expect(wrapper.text()).toContain("2026-12-26（周六）");
    expect(wrapper.text()).toContain("上午");
    expect(wrapper.text()).toContain("¥15.00");
    expect(wrapper.text()).not.toContain("CREATE_REGISTRATION");
    expect(wrapper.text()).not.toContain("scheduleId=");
    const confirmButton = wrapper.findAll("button").find((button) => button.text().trim() === "确认并提交挂号")!;
    await confirmButton.trigger("click");
    await flushPromises();

    expect(messageBox).toHaveBeenCalledWith(
      expect.stringContaining("就诊科室：呼吸内科"),
      "确认挂号",
      expect.anything()
    );
    expect(confirm).toHaveBeenCalledWith(
      { pendingActionId: "pa-triage-1", confirmationToken: "token-triage-1" },
      undefined
    );
    expect(wrapper.text()).toContain("REG2026122500009001");
    expect(wrapper.text()).toContain("待缴费");
    expect(wrapper.emitted("registered")?.[0]?.[0]).toMatchObject({
      registrationNo: "REG2026122500009001",
      status: "WAITING_PAYMENT"
    });
    wrapper.unmount();
  });

  it("刷新页面后从预问诊接口恢复历史消息与推荐科室，并同步给外层分诊结果", async () => {
    info.mockResolvedValueOnce({ recentPreConsultation: { sessionId: 1029 } });
    preConsultation.mockResolvedValueOnce({
      sessionId: 1029,
      messages: [
        { role: "PATIENT", content: "咳嗽两天" },
        { role: "AI", content: "建议呼吸内科就诊" }
      ],
      triageResult: {
        departmentId: 101,
        departmentName: "呼吸内科",
        reason: "咳嗽伴低热",
        summary: "AI 导诊推荐科室：呼吸内科",
        urgency: "LOW",
        aiCallStatus: "SUCCEEDED"
      }
    });

    const wrapper = await mountPanel({ token: "patient-token" });
    await flushPromises();

    expect(info).toHaveBeenCalledWith("patient-token");
    expect(preConsultation).toHaveBeenCalledWith(1029, "patient-token");
    expect(wrapper.text()).toContain("咳嗽两天");
    expect(wrapper.text()).toContain("建议呼吸内科就诊");
    expect(wrapper.emitted("triage-updated")?.[0]?.[0]).toMatchObject({
      departmentId: 101,
      departmentName: "呼吸内科",
      restored: true
    });
    wrapper.unmount();
  });
});
