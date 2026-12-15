const labels = { working: "Working", waiting: "Waiting", review: "Review", postponed: "Postponed", idle: "Idle", unknown: "Unknown" };

export function createStatisticsPanel({ bindChatLink }) {
    const $ = id => document.getElementById(id);
    const panel = $("status-sessions");
    const list = $("status-session-list");
    const buttons = [...$("session-statistics").querySelectorAll("[data-session-status]")];
    let latest, selected, renderedKey = "";

    function render(state) {
        latest = state;
        const scope = state.settings?.statisticsScope || "all";
        const counts = state.statistics?.[scope];
        const current = !!counts && !state.stale && !state.settingsPending;
        for (const button of buttons) {
            button.disabled = !current;
            button.setAttribute("aria-expanded", String(button.dataset.sessionStatus === selected));
        }
        panel.hidden = !selected;
        if (!selected) return;
        $("status-sessions-title").textContent = `${labels[selected]} sessions (${current ? counts[selected] : "-"})`;
        const ids = state.statistics?.sessionIds?.[scope]?.[selected];
        const byId = new Map((state.roster || []).map(item => [item.id, item]));
        const sessions = Array.isArray(ids) ? ids.map(id => byId.get(id)) : undefined;
        const message = state.stale ? "Session data is stale. Waiting for current monitor data."
            : state.settingsPending ? "Applying Focus settings. Waiting for an updated session list."
            : !counts ? "Waiting for current session data."
            : !Array.isArray(ids) ? "Session lists need an updated monitor. Reload extensions in an app-connected session or restart Copilot."
            : sessions.some(item => !item) || ids.length !== counts[selected] ? "Session list is updating. Waiting for the current roster."
            : !sessions.length ? `No ${labels[selected].toLowerCase()} sessions.` : "";
        const visible = message ? [] : sessions;
        const key = JSON.stringify([selected, scope, message, visible.map(item => [item, byId.get(item.parentId)?.name])]);
        if (key === renderedKey) return;
        renderedKey = key;
        const focusedId = list.contains(document.activeElement) ? document.activeElement.dataset.sessionId : null;
        list.replaceChildren();
        $("status-sessions-empty").textContent = message;
        $("status-sessions-empty").hidden = !message;
        for (const item of visible) {
            const row = document.createElement("li");
            const title = document.createElement("div");
            title.className = "status-session-title";
            const link = document.createElement("a");
            link.textContent = item.name || "Session";
            link.dataset.sessionId = item.id;
            bindChatLink(link, item);
            title.append(link);
            if (item.workspaceName) {
                const workspace = document.createElement("span");
                workspace.className = "status-session-workspace muted";
                workspace.textContent = item.workspaceName;
                workspace.title = item.workspaceName;
                title.append(workspace);
            }
            row.append(title);
            const parent = byId.get(item.parentId);
            if (parent) {
                const context = document.createElement("span");
                context.className = "muted";
                context.textContent = `Nested under ${parent.name || "Session"}`;
                row.append(context);
            }
            list.append(row);
        }
        if (focusedId) {
            const replacement = [...list.querySelectorAll("a[href]")].find(link => link.dataset.sessionId === focusedId);
            (replacement || $("status-sessions-close")).focus();
        }
    }

    for (const button of buttons) {
        button.addEventListener("click", () => {
            selected = selected === button.dataset.sessionStatus ? undefined : button.dataset.sessionStatus;
            renderedKey = "";
            render(latest);
        });
    }
    $("status-sessions-close").addEventListener("click", () => {
        const trigger = buttons.find(button => button.dataset.sessionStatus === selected);
        selected = undefined;
        render(latest);
        (trigger && !trigger.disabled ? trigger : $("session-statistics")).focus();
    });
    return { render };
}
