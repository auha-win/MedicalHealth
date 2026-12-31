package com.neusoft.cloudclinic.catalog.application;

import com.neusoft.cloudclinic.catalog.domain.ScheduleTimeSlot;

import java.time.LocalDate;
import java.time.LocalTime;

/**
 * 出诊时段的挂号截止口径。
 *
 * <p>过期时段既不能出现在可挂号源列表里，也不能被下单占用：早于今天的排班一律关闭，
 * 当天按出诊时段的自然结束时刻关闭——上午 12:00、下午 17:30、夜间 21:00。</p>
 */
final class ScheduleSlotWindow {

    private static final LocalTime MORNING_CUTOFF = LocalTime.of(12, 0);
    private static final LocalTime AFTERNOON_CUTOFF = LocalTime.of(17, 30);
    private static final LocalTime EVENING_CUTOFF = LocalTime.of(21, 0);

    private ScheduleSlotWindow() {
    }

    static boolean isClosed(LocalDate scheduleDate, ScheduleTimeSlot timeSlot) {
        if (scheduleDate == null || timeSlot == null) {
            return false;
        }
        LocalDate today = LocalDate.now();
        if (scheduleDate.isBefore(today)) {
            return true;
        }
        if (scheduleDate.isAfter(today)) {
            return false;
        }
        LocalTime cutoff = switch (timeSlot) {
            case MORNING -> MORNING_CUTOFF;
            case AFTERNOON -> AFTERNOON_CUTOFF;
            case EVENING -> EVENING_CUTOFF;
        };
        return !LocalTime.now().isBefore(cutoff);
    }
}