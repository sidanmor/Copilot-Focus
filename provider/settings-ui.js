import { suggestionTopics, defaultSuggestionSettings } from "./preferences-schema.js";

export function createSuggestionSettingsPanel({ container, toggle, requestSettings, listModels, regenerate, onSaved, resetOverride }) {
    const details = document.createElement("details");
    details.className = "suggestion-settings";
    details.innerHTML = `<summary>Suggestion settings</summary>
        <form>
            <p>Shared by Focus and Next prompt suggestions. These settings affect only background suggestions, not chat or Focus ranking.</p>
            <fieldset><legend>Prefer suggestions about</legend></fieldset>
            <p>Soft preferences, not quotas. Select none for balanced suggestions.</p>
            <label>Additional guidance<textarea name="guidance" maxlength="2000" rows="3" placeholder="Prefer small, practical steps. Suggest tests before new features."></textarea></label>
            <p>Up to 2,000 characters. Guidance cannot grant access, authorize work, or change chat instructions. Do not enter secrets.</p>
            <label>Suggestion model<select name="model"><option value="auto">Auto</option></select></label>
            <button type="button" name="retry">Refresh models</button><p class="model-status" role="status"></p>
            <label><input type="checkbox" name="generateAutomatically">Generate automatically</label>
            <label><input type="checkbox" name="openAutomatically">Open panel automatically</label>
            <p>Opening is independent of generation. Closing a panel still suppresses automatic reopening in that session.</p>
            <p class="effective" role="status"></p><button type="button" name="useDefault">Use saved default for this session</button>
            <div class="suggestion-settings-actions"><button type="submit" name="save">Save</button>
            <button type="submit" name="regenerate">Save &amp; regenerate</button>
            <button type="button" name="reset">Reset draft</button></div>
            <p>Save affects future generation. Regeneration consumes Copilot usage and never sends a prompt.</p>
            <p class="save-status" role="status"></p>
        </form>`;
    container.append(details);
    if (toggle) {
        details.classList.add("external-trigger");
        details.querySelector("summary").hidden = true;
        toggle.setAttribute("aria-controls", container.id);
        toggle.setAttribute("aria-expanded", "false");
        toggle.onclick = () => {
            details.open = !details.open;
            toggle.setAttribute("aria-expanded", String(details.open));
        };
    }
    const form = details.querySelector("form");
    const field = name => form.elements.namedItem(name);
    const status = details.querySelector(".save-status");
    const modelStatus = details.querySelector(".model-status");
    let latest, editRevision, dirty = false, busy = false, conflict = false, refreshing = false, models = [], state;
    for (const [id, title] of suggestionTopics) {
        const label = document.createElement("label");
        const input = document.createElement("input");
        input.type = "checkbox"; input.name = "topic"; input.value = id;
        label.append(input, document.createTextNode(title));
        details.querySelector("fieldset").append(label);
    }
    const topics = () => [...form.querySelectorAll('[name="topic"]')];
    function controls() {
        for (const control of form.querySelectorAll("input, textarea, select, button")) control.disabled = busy || !latest;
        field("retry").disabled = busy;
        field("save").disabled = busy || !latest || conflict;
        field("regenerate").disabled = busy || !latest || conflict || !state?.canRegenerate;
        field("useDefault").disabled = busy || !state || state.enabledOverride == null;
    }
    function modelOptions() {
        const selected = field("model").value || latest?.model || "auto";
        field("model").replaceChildren(new Option("Auto", "auto"));
        for (const model of models) field("model").append(new Option(model.name, model.id));
        if (selected !== "auto" && !models.some(model => model.id === selected)) {
            field("model").append(new Option(`${selected} (saved; currently unavailable)`, selected));
        }
        field("model").value = selected;
    }
    function render() {
        if (latest && !dirty) {
            for (const input of topics()) input.checked = latest.topics.includes(input.value);
            field("guidance").value = latest.guidance;
            for (const name of ["generateAutomatically", "openAutomatically"]) field(name).checked = latest[name];
            if (![...field("model").options].some(option => option.value === latest.model)) {
                field("model").append(new Option(`${latest.model} (saved; currently unavailable)`, latest.model));
            }
            field("model").value = latest.model;
            editRevision = latest.revision;
        }
        details.querySelector(".effective").textContent = state ?
            `This session: automatic generation ${state.enabled ? "on" : "off"} (${state.enabledOverride == null ? "saved default" : "session override"}).` : "";
        controls();
    }
    async function refresh() {
        if (refreshing) return;
        refreshing = true;
        try {
            const value = await requestSettings();
            if (!latest || value.revision >= latest.revision) {
                if (dirty && value.revision !== editRevision) {
                    conflict = true;
                    status.textContent = "Settings changed in another view. Your draft is kept. Reset draft loads saved settings.";
                }
                latest = Object.fromEntries(Object.keys(defaultSuggestionSettings()).map(key => [key, value[key]]));
                render();
            }
        } catch (error) { status.textContent = error.message; }
        finally { refreshing = false; }
    }
    async function refreshModels() {
        field("retry").disabled = true;
        modelStatus.textContent = "Loading account models...";
        try {
            models = await listModels();
            modelOptions();
            modelStatus.textContent = "Available account/runtime models. Auto uses the runtime default.";
        } catch (error) {
            modelStatus.textContent = `Models unavailable: ${error.message} Auto remains usable. Use Refresh models to retry.`;
        } finally { controls(); }
    }
    form.oninput = () => { dirty = true; };
    form.onchange = () => { dirty = true; };
    field("retry").onclick = () => { void refreshModels(); };
    field("reset").onclick = () => { dirty = false; conflict = false; status.textContent = ""; void refresh(); };
    field("useDefault").onclick = async () => {
        try { await resetOverride(); } catch (error) { status.textContent = error.message; }
    };
    form.onsubmit = async event => {
        event.preventDefault();
        if (busy || !latest || conflict || !form.reportValidity()) return;
        const regenerateNow = event.submitter === field("regenerate");
        busy = true; controls(); status.textContent = "Saving...";
        try {
            const saved = await requestSettings({
                revision: editRevision, topics: topics().filter(input => input.checked).map(input => input.value),
                guidance: field("guidance").value, model: field("model").value,
                generateAutomatically: field("generateAutomatically").checked, openAutomatically: field("openAutomatically").checked,
            });
            latest = saved; dirty = false; conflict = false;
            await onSaved();
            status.textContent = "Saved. Existing cards are kept; future generation uses these settings.";
            if (regenerateNow) { await regenerate(); status.textContent = "Saved. Regeneration requested; no prompt was sent."; }
        } catch (error) {
            conflict = error.code === "stale_settings";
            status.textContent = error.message;
        } finally { busy = false; render(); }
    };
    details.ontoggle = () => {
        toggle?.setAttribute("aria-expanded", String(details.open));
        if (details.open) { void refresh(); void refreshModels(); }
    };
    controls();
    return {
        sync(value) { state = value; render(); if (details.open) void refresh(); },
        hasDraft: () => details.open && dirty,
    };
}
