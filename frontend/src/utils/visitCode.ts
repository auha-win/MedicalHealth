import { computed, ref, watch } from "vue";
import QRCode from "qrcode";

/**
 * 本地生成就诊码二维码。内容为脱敏的病历号，仅用于演示自助机扫码流程，
 * 不接入医院真实扫码网关，不上传患者信息。
 */
export function useVisitCode(
  recordNo: () => string | number | undefined,
  patientId: () => string | number | undefined
) {
  const dataUrl = ref("");
  const failed = ref(false);

  const payload = computed(() => {
    const no = String(recordNo() ?? "").trim();
    const id = String(patientId() ?? "").trim();
    if (no && no !== "未建档") return `CLOUDCLINIC:${no}`;
    return id ? `CLOUDCLINIC:PATIENT:${id}` : "";
  });

  const displayCode = computed(() => payload.value.replace(/^CLOUDCLINIC:(PATIENT:)?/, ""));

  watch(
    payload,
    async (value) => {
      failed.value = false;
      if (!value) {
        dataUrl.value = "";
        return;
      }
      try {
        dataUrl.value = await QRCode.toDataURL(value, {
          errorCorrectionLevel: "M",
          margin: 1,
          width: 320,
          color: { dark: "#1d1d1f", light: "#ffffff" }
        });
      } catch {
        dataUrl.value = "";
        failed.value = true;
      }
    },
    { immediate: true }
  );

  return { dataUrl, failed, payload, displayCode };
}
