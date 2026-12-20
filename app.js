import { createPromptPanel } from "./prompts.js";
import { createSettingsPanel } from "./settings-ui.js";
import { renderConversation } from "./conversation.js";
import { rankedChoices, priorityView } from "./navigation.mjs";
import { createUpdateBanner } from "./provider/update-ui.js";
import { createStatisticsPanel } from "./statistics-ui.js";
import { createFocusReadAloud } from "./focus-read-aloud.js";

const $ = id => document.getElementById(id);
const token = location.hash.slice(1) || sessionStorage.getItem("focus-arcade-token");
if (token) sessionStorage.setItem("focus-arcade-token", token);
history.replaceState(null, "", location.pathname);
let state;
let selectedId;
let selected;
let familyKey = "";
let messageKey = "";
let loading = 0;
let refreshing = false;
let sending = false;
let pendingState;
let draftTimer;
let lastConversationFetch = 0;
let conversationRequest;
let noticeSource;
let conversationControlsUnavailable = false;
let minimumSettingsRevision = 0;
let latestState;
let browsedSessionId;
let navigating = false;
const drafts = new Map();
const promptPanel = createPromptPanel({
    request: input => api("prompts", input),
    requestSettings: input => api("suggestion_settings", input),
    listModels: async () => (await api("suggestion_models")).models,
    isLocked: () => sending,
    onSending: value => {
        sending = value;
        renderNavigation();
        $("message").disabled = value || navigating;
        $("send").disabled = value || navigating || conversationControlsUnavailable || !$("message").value.trim();
    },
    onSent: id => {
        notice("Prompt accepted by the selected chat as you.");
        if (id === selectedId) void refreshConversation();
    },
    onCompose: (prompt, id) => {
        if (id !== selectedId) throw new Error("The selected session changed. Choose a current prompt.");
        if ($("message").value.trim() && $("message").value !== prompt) {
            throw new Error("Your message draft is kept. Copy this suggestion or clear the draft first.");
        }
        clearTimeout(draftTimer);
        $("message").value = prompt;
        drafts.set(id, prompt);
        void saveDraft(id, prompt);
        $("send").disabled = sending || navigating || conversationControlsUnavailable;
        $("message").focus();
    },
});
const settingsPanel = createSettingsPanel({
    request: input => api("settings", input),
    onSaved: settings => {
        minimumSettingsRevision = settings.revision;
        statisticsPanel.render({ ...latestState, settings, settingsPending: true });
        promptPanel.setBlocked(true);
        void refresh();
    },
});
const statisticsPanel = createStatisticsPanel({ bindChatLink });
const readAloud = createFocusReadAloud((action, input, signal) => api(action, input, signal));
void readAloud.initialize().catch(error => notice(`Read aloud unavailable: ${error.message}`, true));

function node(tag, className = "", text) {
    const element = document.createElement(tag);
    element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}
function notice(text, error = false, source = "action") {
    noticeSource = source;
    $("notice").textContent = text;
    $("notice").classList.toggle("error", error);
}
async function api(action, input = {}, signal) {
    const response = await fetch("/api", { method: "POST", headers: { "Content-Type": "application/json", "X-Focus-Token": token }, body: JSON.stringify({ action, input }), signal });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || `Request failed (${response.status}).`), { code: data.code });
    return data;
}
createUpdateBanner({
    container: $("plugin-updates"),
    read: () => api("plugin_update"),
    dismiss: version => api("dismiss_plugin_update", { version }),
});
function minutes(value) { return value < 1 ? "<1 min" : `${Math.ceil(value)} min`; }
function estimatedMinutes(value) { return value < 1 ? "<1 min" : `~${minutes(value)}`; }
function time(value) { return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
function status(item) { return ({ busy: "Working", idle: "Idle", attention: "Waiting for you", unknown: "Unknown" })[item.status] || "Unknown"; }
function bindChatLink(element, item) {
    if (!item?.appUrl?.startsWith("ghapp://sessions/")) {
        element.removeAttribute("href");
        element.setAttribute("aria-disabled", "true");
        element.title = "Native chat link unavailable.";
        return;
    }
    element.href = item.appUrl;
    element.target = "_blank";
    element.rel = "noopener noreferrer";
    element.removeAttribute("aria-disabled");
}
function refreshConversation() {
    const id = selectedId;
    if (conversationRequest?.id === id) return conversationRequest.promise;
    lastConversationFetch = Date.now();
    const promise = loadConversation().catch(error => {
        if (id !== selectedId) return;
        notice(error.message, true, "conversation");
        if (error.code === "app_tools_unavailable") {
            conversationControlsUnavailable = true;
            $("message").disabled = true;
            $("send").disabled = true;
            $("delivery-note").textContent = "Reply in Open chat. Messaging is unavailable here; your draft is kept.";
            $("chat-source").textContent = "Conversation available in native chat";
            if (!messageKey) $("conversation").textContent = "Use Open chat to read and reply to this session.";
        }
    }).finally(() => {
        if (conversationRequest?.promise === promise) conversationRequest = null;
    });
    conversationRequest = { id, promise };
    return promise;
}
function saveDraft(id, message) {
    return api("draft", { sessionId: id, message }).catch(error => notice(`Draft not saved: ${error.message}`, true));
}
async function selectSession(id) {
    if (sending) return;
    readAloud.selectSession(id);
    const sequence = ++loading;
    clearTimeout(draftTimer);
    if (selectedId) {
        drafts.set(selectedId, $("message").value);
        await saveDraft(selectedId, $("message").value);
    }
    if (sequence !== loading || sending) return;
    selected = state.family.find(item => item.id === id);
    if (!selected) return;
    selectedId = id;
    navigating = false;
    renderNavigation();
    promptPanel.select(id);
    conversationControlsUnavailable = false;
    bindChatLink($("open-chat"), selected);
    $("chat-title").textContent = selected.name;
    $("chat-header").hidden = id === state.choice?.sessionId;
    $("message").setAttribute("aria-label", `Message ${selected.name}`);
    $("message").value = drafts.get(id) || "";
    $("message").disabled = false;
    $("send").disabled = !$("message").value.trim();
    const native = id === state.hostSessionId;
    $("composer-label").textContent = native ? "Reply" : "Message agent";
    $("send").textContent = native ? "Send" : "Send to agent";
    $("delivery-note").textContent = native
        ? "As you"
        : "Agent message";
    $("delivery-note").title = native ? "Sent as a user message in this chat."
        : "This runtime can send agent messages to other sessions. Open chat to reply there as you.";
    messageKey = "";
    $("conversation").textContent = "Loading conversation…";
    $("links").replaceChildren();
    renderFamily();
    try {
        if (!drafts.has(id)) {
            const draft = await api("draft", { sessionId: id });
            if (sequence !== loading || id !== selectedId) return;
            if (!drafts.has(id) && !$("message").value) {
                $("message").value = draft.message;
                drafts.set(id, draft.message);
                $("send").disabled = sending || navigating || conversationControlsUnavailable || !draft.message.trim();
            }
        }
    } catch (error) { if (id === selectedId) notice(`Draft could not load: ${error.message}`, true, "draft"); }
    if (sequence === loading && id === selectedId) await refreshConversation();
}
function renderFamily() {
    const key = JSON.stringify([state.family, selectedId, state.choice?.sessionId]);
    if (key === familyKey) return;
    familyKey = key;
    $("family").replaceChildren();
    $("family-count").textContent = state.family.length;
    for (const item of state.family) {
        const row = node("div", "family-row");
        row.style.setProperty("--depth", item.depth);
        const button = node("button", `family-select${item.id === selectedId ? " selected" : ""}`);
        button.setAttribute("aria-pressed", String(item.id === selectedId));
        button.setAttribute("aria-label", `${item.name}, ${status(item)}${item.id === state.choice.sessionId ? ", up next" : ""}`);
        button.dataset.status = item.status;
        button.title = item.name;
        button.append(node("i", `status-dot ${item.status}`), node("span", "family-name", item.name));
        if (item.id === state.choice.sessionId) button.append(node("span", "recommended-marker", "Next"));
        button.append(node("span", "family-state", status(item)));
        button.onclick = () => selectSession(item.id).catch(error => notice(error.message, true));
        const open = node("a", "icon-button family-open", "↗");
        open.title = `Open ${item.name}`;
        open.setAttribute("aria-label", `Open chat: ${item.name}`);
        bindChatLink(open, item);
        row.append(button, open);
        $("family").append(row);
    }
}
async function loadConversation() {
    if (!selectedId) return;
    const id = selectedId;
    const data = await api("conversation", { sessionId: id });
    if (id !== selectedId) return;
    lastConversationFetch = Date.now();
    conversationControlsUnavailable = data.canSend === false;
    $("message").disabled = sending || navigating;
    $("send").disabled = sending || navigating || conversationControlsUnavailable || !$("message").value.trim();
    $("delivery-note").textContent = conversationControlsUnavailable ? "Read only"
        : id === state.hostSessionId ? "As you" : "Agent message";
    $("delivery-note").title = conversationControlsUnavailable
        ? "Desktop messaging is unavailable here. You can keep a draft; Open chat to send it."
        : id === state.hostSessionId ? "Sent as a user message in this chat."
            : "This runtime can send agent messages to other sessions. Open chat to reply there as you.";
    if (noticeSource === "conversation") notice("");
    $("chat-source").textContent = data.source === "indexed"
        ? "Indexed history · may lag live chat"
        : data.source === "persisted" ? "Latest saved exchange · not live" : "Live conversation";
    $("chat-source").title = data.note || "";
    const key = JSON.stringify(data);
    if (key === messageKey) return;
    messageKey = key;
    const container = $("conversation");
    const bottom = container.scrollHeight - container.scrollTop - container.clientHeight < 80;
    readAloud.beginRender();
    container.replaceChildren();
    if (!data.available || !data.messages.length) {
        container.append(node("p", "muted", data.note || "No readable history is available. Open the live chat."));
    }
    for (const message of data.messages) {
        const block = node("article", `message ${message.role}`);
        const label = node("div", "message-label", message.role === "user"
            ? message.source?.startsWith("agent-") ? "Agent relay" : "You" : "Copilot");
        if (message.timestamp) label.append(node("span", "message-time", new Date(message.timestamp).toLocaleString()));
        const content = node("div", "message-content");
        renderConversation(content, message.content);
        if (message.role === "assistant") readAloud.attach(message, content, label, id);
        block.append(label, content);
        container.append(block);
    }
    readAloud.finishRender(id);
    if (bottom) container.scrollTop = container.scrollHeight;
    $("links").replaceChildren();
    $("link-count").textContent = data.links.length;
    $("link-count").hidden = !data.links.length;
    if (!data.links.length) $("links").append(node("p", "muted", "No links in the available conversation history."));
    for (const link of data.links) {
        const anchor = node("a", "link-card", link.label);
        anchor.href = link.url; anchor.target = "_blank"; anchor.rel = "noopener noreferrer";
        anchor.append(node("small", "", link.url));
        $("links").append(anchor);
    }
}
function showCalendar(calendar, failure) {
    if (!calendar?.known || !calendar.workingHoursKnown) {
        $("calendar-label").textContent = calendar?.known || calendar?.unavailableReason === "working_hours"
            ? "Working hours unknown · no time budget" : "No calendar · ranking without time limits";
        $("calendar-detail").textContent = `Focus still ranks priority, effort and context-switch cost. No free-time window is assumed.${failure ? ` ${failure}` : ""}`;
    } else if (calendar.outsideWorkingHours) {
        $("calendar-label").textContent = "Outside working hours · 0 min available";
        $("calendar-detail").textContent = `Working-hours zone: ${calendar.workingTimeZone}. ${calendar.nextWorkStartsAt ? `Work resumes ${new Date(calendar.nextWorkStartsAt).toLocaleString([], { timeZone: calendar.workingTimeZone })}.` : "No upcoming working period found."} Focus continues recommending work without counting non-working time.`;
    } else if (calendar.inMeeting) {
        $("calendar-label").textContent = `Busy until ${time(calendar.busyUntil)}`;
        $("calendar-detail").textContent = "Recommendations are for after your current event.";
    } else {
        $("calendar-label").textContent = `${minutes(Math.max(0, (calendar.freeUntil - Date.now()) / 60000))} working time · ${calendar.limitReason === "workday_end" ? "until work ends" : "until next event"}`;
        $("calendar-detail").textContent = `Checked ${time(calendar.checkedAt)}. Limited to configured working days and hours in ${calendar.workingTimeZone}. Free, cancelled and declined events are excluded.`;
    }
    $("calendar-label").title = $("calendar-detail").textContent;
}
async function applyState(next, force = false) {
    if (next.settings && next.settings.revision < minimumSettingsRevision) return;
    latestState = next;
    next = priorityView(next, browsedSessionId);
    if (browsedSessionId && next.choice?.sessionId !== browsedSessionId) browsedSessionId = undefined;
    renderNavigation();
    settingsPanel.render(next);
    statisticsPanel.render(next);
    showCalendar(next.calendar, next.errors?.calendar);
    const errors = Object.entries(next.errors || {}).filter(([source]) => source !== "calendar").map(([source, message]) => `${source}: ${message}`);
    if (next.historyReadFailures?.length) errors.push(`History coverage: ${next.historyReadFailures.length} session${next.historyReadFailures.length === 1 ? "" : "s"} could not be read. Focus ranks the available evidence; Open chat has the full conversation.`);
    if (next.stale) errors.unshift("Monitoring state is stale. No new recommendation is being presented as current.");
    $("source-errors").hidden = !errors.length;
    $("source-errors").textContent = errors.join("\n");
    $("monitor-status").textContent = next.settingsPending ? "Applying settings..." : next.phase === "waiting_for_app" ? "Waiting for Copilot" : next.stale ? "Monitor disconnected" : next.phase === "analyzing" ? "Analyzing changes…" : next.phase === "starting" ? "Starting monitor…" : "Monitoring";
    $("coverage").textContent = `${next.monitoredCount || 0} sessions monitored`;
    $("coverage").title = `${next.historyCount || 0} with readable ${next.historySource === "persisted" ? "saved" : "indexed"} context; ${next.missingReplyCount || 0} without a readable reply.`;
    $("last-update").textContent = next.updatedAt ? `Updated ${time(next.sourceUpdatedAt || next.updatedAt)}` : "";
    if (next.phase === "waiting_for_app" && !$("empty-state").hidden) {
        $("empty-title").textContent = "Waiting for Copilot session controls";
        $("empty-description").textContent = "Focus needs an app-connected monitor; an idle chat is enough. A standalone canvas cannot provide desktop session controls. Cached data is not current.";
    }
    if (next.stale) {
        promptPanel.setBlocked(true);
        if (state?.choice) $("recommendation-label").textContent = "Last recommendation · not current";
        return;
    }
    const familyChanged = state?.choice?.rootId !== next.choice?.rootId;
    const recommendationChanged = state?.choice?.sessionId !== next.choice?.sessionId;
    const draftActive = sending || promptPanel.hasDraft() || !!$("message").value.trim() || document.activeElement === $("message");
    if (!force && state?.choice && (familyChanged || recommendationChanged) && draftActive) {
        pendingState = latestState;
        $("recommendation-label").textContent = "Previous recommendation";
        promptPanel.setBlocked(!next.family?.some(item => item.id === selectedId));
        $("pending-switch").hidden = false;
        $("pending-switch").querySelector("span").textContent = next.choice ? "A new item needs you. Your draft is safe." : "This request cleared. Your draft is safe.";
        return;
    }
    pendingState = null;
    $("pending-switch").hidden = true;
    state = next;
    renderNavigation();
    promptPanel.setBlocked(false);
    $("empty-state").hidden = !!next.choice;
    $("focus-content").hidden = !next.choice;
    if (!next.choice) {
        promptPanel.select(null);
        $("empty-title").textContent = next.settingsPending ? "Applying Focus settings" : next.statistics?.included.total === 0 ? "No sessions included" : next.phase === "analyzing" ? "Checking updated work" : next.missingReplyCount ? "Some session context is missing" : "No pending action found";
        $("empty-description").textContent = next.settingsPending ? "Waiting for the monitor to apply your selections and ranking guidance."
            : next.statistics?.included.total === 0 ? "Choose sessions in Settings to include them in Focus."
            : next.phase === "analyzing"
            ? next.ai?.pendingCount ? `Ranking ${next.ai.pendingCount} updated session${next.ai.pendingCount === 1 ? "" : "s"}. Live requests appear without waiting for AI.`
                : "Refreshing conversation evidence. Live requests appear without waiting for AI."
            : next.missingReplyCount ? `${next.missingReplyCount} session${next.missingReplyCount === 1 ? " has" : "s have"} no readable reply to assess. Native chat may have newer work. Focus keeps checking.`
                : "No confirmed decision or deliverable awaiting review. Focus keeps checking for changes.";
        return;
    }
    const item = next.family.find(value => value.id === next.choice.sessionId);
    bindChatLink($("open-recommended"), item);
    $("recommended-name").textContent = item?.name || "Session";
    $("recommendation-label").textContent = browsedSessionId ? "In focus" : next.choice.explicit ? "Needs you" : "Up next";
    $("estimate").textContent = estimatedMinutes(next.choice.minutes);
    $("estimate").title = `${next.choice.effort} effort · estimated reading, action and switching time`;
    $("reason").textContent = next.choice.reason;
    $("next-action").textContent = next.choice.nextAction;
    $("costs").textContent = `${next.choice.source} · ${next.choice.confidence} confidence · ${next.choice.effort} effort. Read ${estimatedMinutes(next.choice.readingMinutes)}, act ${estimatedMinutes(next.choice.actionMinutes)}, switch ${next.choice.switchMinutes ? estimatedMinutes(next.choice.switchMinutes) : "0 min"}.`;
    $("window-note").hidden = next.choice.fits !== false || !!next.calendar?.outsideWorkingHours;
    $("window-note").textContent = next.calendar?.inMeeting ? "For after your current event." : "Longer than your current working-time window.";
    $("reviewed").hidden = next.choice.explicit;
    renderFamily();
    if (familyChanged || recommendationChanged || !next.family.some(value => value.id === selectedId)) {
        void selectSession(next.choice.sessionId).catch(error => {
            navigating = false;
            renderNavigation();
            notice(error.message, true, "conversation");
        });
    } else if (Date.now() - lastConversationFetch > 10000) void refreshConversation();
}
function renderNavigation() {
    const choices = rankedChoices(latestState);
    const index = choices.findIndex(item => item.sessionId === (state?.choice?.sessionId || latestState?.choice?.sessionId));
    const disabled = navigating || sending || !latestState || latestState.stale || latestState.settingsPending;
    $("priority-position").textContent = `${index < 0 ? 0 : index + 1}/${choices.length}`;
    $("priority-position").title = index < 0 ? "No current ranked session" : `Priority ${index + 1} of ${choices.length}`;
    $("priority-prev").disabled = disabled || index <= 0;
    $("priority-next").disabled = disabled || index >= choices.length - 1;
}
async function movePriority(direction) {
    if (navigating || sending || !latestState || latestState.stale || latestState.settingsPending) return;
    const choices = rankedChoices(latestState);
    const index = choices.findIndex(item => item.sessionId === state?.choice?.sessionId);
    const choice = choices[index + direction];
    if (!choice) return;
    navigating = true;
    browsedSessionId = choice.sessionId === latestState.choice?.sessionId ? undefined : choice.sessionId;
    $("message").disabled = true;
    $("send").disabled = true;
    renderNavigation();
    try {
        await applyState(latestState, true);
        if (state.choice?.sessionId !== choice.sessionId) throw new Error("This priority session is no longer available. Refresh Focus.");
    } catch (error) {
        navigating = false;
        $("message").disabled = sending;
        $("send").disabled = sending || conversationControlsUnavailable || !$("message").value.trim();
        renderNavigation();
        notice(error.message, true);
    }
}
async function refresh() {
    if (refreshing) return;
    refreshing = true;
    $("refresh").disabled = true;
    try { await applyState(await api("focus_state")); }
    catch (error) {
        statisticsPanel.render({ ...latestState, stale: true });
        promptPanel.setBlocked(true);
        $("monitor-status").textContent = "Connection error";
        $("source-errors").hidden = false;
        $("source-errors").textContent = error.message;
    }
    finally { refreshing = false; $("refresh").disabled = false; }
}
$("refresh").onclick = refresh;
$("priority-prev").onclick = () => { void movePriority(-1); };
$("priority-next").onclick = () => { void movePriority(1); };
for (const tab of ["chat", "links"]) $(`tab-${tab}`).onclick = () => {
    $("conversation").hidden = tab !== "chat";
    $("links").hidden = tab !== "links";
    for (const name of ["chat", "links"]) {
        $(`tab-${name}`).classList.toggle("active", tab === name);
        $(`tab-${name}`).setAttribute("aria-pressed", String(tab === name));
    }
};
async function feedback(action) {
    if (!state?.choice) return;
    try {
        await api("focus_feedback", { sessionId: state.choice.sessionId, evidence: state.choice.evidence, action });
        await refresh();
    } catch (error) { notice(error.message, true); }
}
$("reviewed").onclick = () => feedback("reviewed");
$("snooze").onclick = () => feedback("snooze");
$("switch-now").onclick = async () => {
    if (!pendingState || sending) return;
    const next = pendingState;
    if (selectedId) await saveDraft(selectedId, $("message").value);
    await applyState(next, true);
};
$("message").oninput = () => {
    drafts.set(selectedId, $("message").value);
    $("send").disabled = sending || navigating || conversationControlsUnavailable || !$("message").value.trim();
    clearTimeout(draftTimer);
    const id = selectedId, message = $("message").value;
    draftTimer = setTimeout(() => { void saveDraft(id, message); }, 500);
};
$("message").onkeydown = event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); $("composer").requestSubmit(); }
};
$("composer").onsubmit = async event => {
    event.preventDefault();
    if (sending || navigating || !selectedId || !$("message").value.trim()) return;
    if (conversationControlsUnavailable) {
        notice("Messaging is unavailable here. Open chat to send; your draft is kept.");
        return;
    }
    const id = selectedId, message = $("message").value;
    let accepted = false;
    clearTimeout(draftTimer);
    sending = true;
    renderNavigation();
    promptPanel.sync();
    $("send").disabled = true;
    $("message").disabled = true;
    try {
        const result = await api("send_message", { sessionId: id, message, requestId: crypto.randomUUID() });
        accepted = true;
        drafts.set(id, ""); $("message").value = ""; await saveDraft(id, "");
        notice(result.delivery === "native" ? "Message accepted by this chat." : "Agent relay accepted. Read its reply in the native chat.");
        await loadConversation();
    } catch (error) {
        notice(accepted ? `Message accepted, but the conversation could not refresh: ${error.message}`
            : `Delivery not confirmed: ${error.message} Check the native chat before retrying. Draft kept.`, true);
    }
    finally { sending = false; $("message").disabled = false; $("send").disabled = conversationControlsUnavailable || !$("message").value.trim(); promptPanel.sync(); renderNavigation(); }
};
async function tick() {
    await refresh();
    setTimeout(tick, 1000);
}
tick();
