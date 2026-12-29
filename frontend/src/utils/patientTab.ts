import { ref } from "vue";

/**
 * 患者端底部 TabBar 与门户内容区的共享状态。
 *
 * ShellLayout 渲染底部 TabBar，PatientPortal 根据分组显示首页概览或业务页签区，
 * 两者通过同一个响应式引用保持同步，避免路由参数 patientTab 与页签状态冲突。
 */
export type PatientTabGroup = "home" | "visit" | "record";

export const patientTabGroup = ref<PatientTabGroup>("home");

export const PATIENT_TAB_GROUPS: Array<{
  key: PatientTabGroup | "mine";
  label: string;
}> = [
  { key: "home", label: "首页" },
  { key: "visit", label: "就诊" },
  { key: "record", label: "记录" },
  { key: "mine", label: "我的" }
];

/** 从业务页签 key 反推所属 TabBar 分组。 */
export function groupForPortalTab(tab: string): PatientTabGroup {
  return tab === "record" ? "record" : "visit";
}
