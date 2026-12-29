/**
 * 适老模式（大字模式）字号缩放。
 *
 * 原理：style.css 中患者端字号全部以 `calc(Npx * var(--fs-scale))` 定义，
 * 这里只需改写根元素的 `--fs-scale`，所有使用字号变量的组件同步放大。
 *
 * 医疗类应用适老化要求：正文字号默认 16px、支持放大至 20px。
 * 本项目基准正文为 15px，档位设为 1 / 1.15 / 1.3（约 15 / 17.3 / 19.5px）。
 */
import { ref, watch } from "vue";

export type FontScaleLevel = 0 | 1 | 2;

const STORAGE_KEY = "cloudclinic.fontScale";

/** 档位对应的倍率 */
export const FONT_SCALE_VALUES: Record<FontScaleLevel, number> = {
  0: 1,
  1: 1.15,
  2: 1.3
};

export const FONT_SCALE_LABELS: Record<FontScaleLevel, string> = {
  0: "标准",
  1: "大字",
  2: "特大"
};

function loadLevel(): FontScaleLevel {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return 0;
    const parsed = Number(raw);
    return parsed === 1 || parsed === 2 ? (parsed as FontScaleLevel) : 0;
  } catch {
    return 0;
  }
}

export const fontScaleLevel = ref<FontScaleLevel>(loadLevel());

export const fontScale = ref<number>(FONT_SCALE_VALUES[fontScaleLevel.value]);

function applyToDocument(level: FontScaleLevel) {
  const value = FONT_SCALE_VALUES[level];
  fontScale.value = value;
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.setProperty("--fs-scale", String(value));
  root.dataset.fontScale = String(level);
  try {
    localStorage.setItem(STORAGE_KEY, String(level));
  } catch {
    // 隐私模式或存储配额不足时忽略，仅本次会话生效
  }
}

watch(fontScaleLevel, (level) => applyToDocument(level), { immediate: true });

/** 循环切换：标准 → 大字 → 特大 → 标准 */
export function cycleFontScale(): FontScaleLevel {
  fontScaleLevel.value = ((fontScaleLevel.value + 1) % 3) as FontScaleLevel;
  return fontScaleLevel.value;
}

export function setFontScale(level: FontScaleLevel) {
  fontScaleLevel.value = level;
}
