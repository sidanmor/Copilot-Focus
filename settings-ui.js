import { isIncluded, descendantIds } from "./selection.mjs";

export function createSettingsPanel({ request, onSaved }) {
    const $ = id => document.getElementById(id);
    let latest, busy = false, dirty = false, conflicted = false, editRevision, rosterKey = "", awaitingRevision;
    const status = (message, error = false) => {
        $("settings-status").textContent = message;
        $("settings-status").classList.toggle("error", error);
    };
    const fields = ["default-included", "selection-guidance"];
    for (const id of fields) $(id).oninput = () => {
        if (!dirty) editRevision = latest?.settings?.revision;
        dirty = true;
    };

    async function update(input, savedForm = false) {
        if (busy || !latest?.settings) return;
        busy = true;
        status("Saving...");
        for (const control of $("focus-settings").querySelectorAll("input, textarea, button")) control.disabled = true;
        $("statistics-scope").disabled = true;
        try {
            const settings = await request({ ...input, revision: savedForm && dirty ? editRevision : latest.settings.revision });
            if (savedForm) dirty = false;
            else if (dirty) editRevision = settings.revision;
            latest = { ...latest, settings, settingsPending: true };
            awaitingRevision = settings.revision;
            status("Saved. Applying to Focus...");
            render(latest);
            onSaved(settings);
        } catch (error) {
            status(error.message, true);
            if (error.code === "stale_settings") {
                conflicted = true;
                status(`${error.message} Your draft is kept. Reset draft loads the saved settings.`, true);
            }
        } finally { busy = false; render(latest); }
    }

    function render(state) {
        if (latest?.settings && state.settings?.revision < latest.settings.revision) return;
        latest = state;
        const settings = state.settings;
        const ready = !!settings && !state.stale && Array.isArray(state.roster) && state.canEditSettings === true && !state.settingsPending;
        const disabled = busy || !ready;
        if (ready && awaitingRevision && settings.revision >= awaitingRevision) {
            awaitingRevision = null;
            status("Saved.");
        }
        const scope = settings?.statisticsScope || "all";
        $("statistics-scope").value = scope;
        $("statistics-scope").disabled = disabled;
        const counts = state.statistics?.[scope];
        $("session-statistics").setAttribute("aria-label", state.stale ? "Last known session statistics" : "Session statistics");
        for (const key of ["working", "waiting", "review", "postponed", "idle", "unknown"]) {
            $(`count-${key}`).textContent = !state.stale && !state.settingsPending && counts ? counts[key] : "-";
        }
        $("stat-unknown").hidden = !counts?.unknown;
        $("settings-summary").textContent = settings && counts ? `Settings (${state.statistics.included.total}/${state.statistics.all.total})` : "Settings";
        $("settings-roster-note").textContent = ready ? "Include in Focus. Parent checkboxes control their children." : "Waiting for a current, updated monitor.";
        $("settings-save").disabled = disabled || conflicted;
        $("settings-reset").disabled = busy || !settings;
        for (const id of fields) $(id).disabled = disabled;
        if (settings && !dirty) {
            $("default-included").checked = settings.defaultIncluded;
            $("selection-guidance").value = settings.guidance;
            editRevision = settings.revision;
        }
        const roster = state.roster || [];
        const key = JSON.stringify(roster.map(item => [item.id, item.name, item.depth]));
        if (key !== rosterKey) {
            rosterKey = key;
            $("session-options").replaceChildren();
            for (const item of roster) {
                const label = document.createElement("label");
                label.className = "session-option";
                label.style.setProperty("--depth", item.depth || 0);
                const input = document.createElement("input");
                input.type = "checkbox"; input.dataset.id = item.id;
                input.onchange = () => { void update({ action: "include", sessionId: item.id, included: input.checked }); };
                const text = document.createElement("span");
                text.textContent = item.name;
                label.append(input, text);
                $("session-options").append(label);
            }
        }
        const byId = new Map(roster.map(item => [item.id, item]));
        for (const input of $("session-options").querySelectorAll("input")) {
            const item = byId.get(input.dataset.id);
            const ids = [...descendantIds(item.id, roster)];
            const checked = ids.filter(id => isIncluded(settings, id)).length;
            input.checked = checked === ids.length;
            input.indeterminate = checked > 0 && checked < ids.length;
            input.disabled = disabled;
            input.title = `${item.name}: ${isIncluded(settings, item.id) ? "included" : "excluded"}${input.indeterminate ? "; children differ" : ""}`;
        }
    }

    $("statistics-scope").onchange = () => { void update({ action: "scope", statisticsScope: $("statistics-scope").value }); };
    $("settings-form").onsubmit = event => {
        event.preventDefault();
        void update({ action: "save", defaultIncluded: $("default-included").checked, guidance: $("selection-guidance").value }, true);
    };
    $("settings-reset").onclick = () => { dirty = false; conflicted = false; status(""); if (latest) render(latest); };
    return { render };
}
