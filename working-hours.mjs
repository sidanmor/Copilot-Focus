const days = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const windowsZones = { UTC: "UTC", "Israel Standard Time": "Asia/Jerusalem", "GTB Standard Time": "Europe/Bucharest" };

function clock(value) {
    if (value && typeof value === "object") {
        const { hour, minute, second = 0 } = value;
        if (Number.isInteger(hour) && Number.isInteger(minute) && Number.isInteger(second) &&
            hour >= 0 && hour < 24 && minute >= 0 && minute < 60 && second >= 0 && second < 60) return hour * 3600 + minute * 60 + second;
        throw new Error("Working hours returned an invalid time.");
    }
    const match = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(value || "");
    if (!match) throw new Error("Working hours returned an invalid time.");
    return clock({ hour: Number(match[1]), minute: Number(match[2]), second: Number(match[3] || 0) });
}

export function parseWorkingHours(result) {
    if (typeof result === "string") {
        const match = /Mailbox settings retrieved successfully\.\s*(\{[\s\S]*\})\s*(?:CorrelationId:[\s\S]*)?$/.exec(result.trim());
        if (!match) throw new Error("Working hours settings did not contain readable mailbox settings.");
        result = JSON.parse(match[1]);
    }
    const source = result?.workingHours;
    if (!source || !Array.isArray(source.daysOfWeek) || !source.daysOfWeek.length ||
        source.daysOfWeek.some(day => !days.includes(day))) throw new Error("Working days are missing or invalid.");
    const start = clock(source.startTime), end = clock(source.endTime);
    if (start === end) throw new Error("Working hours must have distinct start and end times.");
    const zone = typeof source.timeZone === "string" ? source.timeZone : source.timeZone?.name;
    if (!zone) throw new Error("The working-hours time zone is missing.");
    const timeZone = windowsZones[zone] || zone;
    try { new Intl.DateTimeFormat("en", { timeZone }).format(0); }
    catch { throw new Error(`Unsupported working-hours time zone: ${zone}. No time budget was assumed.`); }
    return { daysOfWeek: [...new Set(source.daysOfWeek)], start, end, timeZone };
}

function components(format, epoch) {
    const parts = Object.fromEntries(format.formatToParts(epoch).filter(part => part.type !== "literal").map(part => [part.type, Number(part.value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function boundary(format, date, seconds, isEnd) {
    const local = date + seconds * 1000;
    // Sample both sides of an offset transition; ambiguous boundaries use the shorter window.
    const offsets = new Set([-86400000, 0, 86400000].map(delta => {
        const epoch = local + delta;
        return components(format, epoch) - epoch;
    }));
    const candidates = [...offsets].map(offset => local - offset).filter(epoch => components(format, epoch) === local);
    if (!candidates.length) throw new Error("A working-hours boundary falls in a daylight-saving gap. No time budget was assumed.");
    return isEnd ? Math.min(...candidates) : Math.max(...candidates);
}

export function workingWindow(hours, now) {
    const format = new Intl.DateTimeFormat("en-GB", { timeZone: hours.timeZone, year: "numeric", month: "2-digit",
        day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const today = new Date(components(format, now));
    today.setUTCHours(0, 0, 0, 0);
    let nextStart = null;
    for (let offset = -1; offset <= 8; offset++) {
        const date = today.getTime() + offset * 86400000;
        if (!hours.daysOfWeek.includes(days[new Date(date).getUTCDay()])) continue;
        const start = boundary(format, date, hours.start, false);
        const end = boundary(format, date + (hours.end < hours.start ? 86400000 : 0), hours.end, true);
        if (end <= start) throw new Error("The working-hours window is invalid after time-zone conversion.");
        if (start <= now && now < end) return { outsideWorkingHours: false, workEndsAt: end, nextWorkStartsAt: null, workingTimeZone: hours.timeZone };
        if (start > now && nextStart === null) nextStart = start;
    }
    return { outsideWorkingHours: true, workEndsAt: null, nextWorkStartsAt: nextStart, workingTimeZone: hours.timeZone };
}
