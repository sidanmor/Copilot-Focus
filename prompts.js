import { createSuggestionSettingsPanel } from "./provider/settings-ui.js";

export function createPromptPanel({ request, requestSettings, listModels, isLocked, onSending, onSent, onCompose }) {
    const $ = id => document.getElementById(id);
    const cards = $("prompt-cards");
    const edits = new Map();
    let view;
    let timer;
    let blocked = false;
    let submitting = false;
    const settingsPanel = createSuggestionSettingsPanel({
        container: $("prompt-settings"),
        toggle: $("prompt-settings-toggle"),
        requestSettings, listModels,
        onSaved: refresh,
        regenerate: () => act("regenerate"),
        resetOverride: () => act("enabled", { enabled: null }),
    });

    function error(message = "") {
        $("prompt-error").textContent = message;
        $("prompt-error").hidden = !message;
    }

    function controls() {
        const state = view?.state;
        const locked = blocked || view?.pending || isLocked() || !state?.available;
        $("prompt-auto").disabled = !!locked;
        $("prompt-more").disabled = !!locked || !state?.canAddMore;
        $("prompt-regenerate").disabled = !!locked || !state?.canRegenerate;
        $("prompt-regenerate").textContent = state?.status === "error" ? "Retry" : "Regenerate";
        $("prompt-more").title = state?.suggestions?.length >= 6 ? "Six-card limit reached. Regenerate to start again." : "Append up to three ideas, up to six total.";
        for (const control of cards.querySelectorAll("button, textarea")) {
            control.disabled = !!locked || !["ready", "error"].includes(state?.status);
        }
    }

    async function act(action, extra = {}) {
        const scope = view;
        if (!scope?.state?.available || scope.pending || blocked || isLocked()) return;
        const input = { sessionId: scope.id, action, providerId: scope.state.providerId,
            revision: scope.state.revision, ...extra };
        scope.pending = true;
        error();
        const nativeSend = action === "select" && scope.state.delivery !== "draft";
        if (action === "select") submitting = true;
        if (nativeSend) onSending(true);
        controls();
        try {
            const result = await request(input);
            if (action === "select" && result.delivery === "draft") onCompose(result.prompt, scope.id);
            else if (action === "select") onSent(scope.id);
            else if (scope === view) render(result);
        } catch (failure) {
            if (scope === view) error(failure.message);
        } finally {
            if (action === "select") submitting = false;
            if (nativeSend) onSending(false);
            scope.pending = false;
            if (scope === view) { await refresh(); controls(); }
        }
    }

    function element(tag, className = "", text) {
        const item = document.createElement(tag);
        item.className = className;
        if (text !== undefined) item.textContent = text;
        return item;
    }

    function render(state) {
        if (state.sessionId !== view.id) throw new Error("Suggestions belong to a different session.");
        const previous = view.state;
        if (previous?.providerId === state.providerId && previous.revision > state.revision) return;
        view.state = state;
        $("prompt-auto").checked = state.enabled ?? true;
        $("prompt-auto").title = state.enabledOverride == null ? "Using saved generation default. Changing this sets a session override." : "Session override. Use Suggestion settings to return to the saved default.";
        settingsPanel.sync(state);
        const draftOnly = state.delivery === "draft";
        $("prompt-hint").textContent = draftOnly ? "Choose a prompt to draft a message." : "Choose a prompt to send as you.";
        $("prompt-status").textContent = state.available && state.status === "ready" ? "" : state.message;
        $("prompt-status").hidden = !$("prompt-status").textContent;
        if (!state.available) { controls(); return; }
        const kept = new Set((state.suggestions || []).map(item => item.id));
        const draft = edits.get(view.id);
        if (draft) for (const id of draft.keys()) if (!kept.has(id)) draft.delete(id);
        const existing = new Map([...cards.children].map(card => [card.dataset.id, card]));
        for (const [id, card] of existing) if (!kept.has(id)) card.remove();
        for (const suggestion of state.suggestions || []) {
            if (existing.has(suggestion.id)) continue;
            const target = view.id;
            if (!edits.has(target)) edits.set(target, new Map());
            const saved = edits.get(target);
            const card = element("article", "prompt-card");
            card.dataset.id = suggestion.id;
            const send = element("button", "prompt-send");
            send.type = "button";
            send.title = `${draftOnly ? "Use prompt without sending" : "Send as you to this session"}:\n${suggestion.prompt}`;
            send.setAttribute("aria-label", `${draftOnly ? "Use" : "Send"} prompt: ${suggestion.label}`);
            send.append(element("strong", "", suggestion.label), element("span", "prompt-preview", suggestion.prompt));
            send.onclick = () => { void act("select", { id: suggestion.id }); };
            const actions = element("div", "prompt-actions");
            const edit = element("button", "button subtle-button", "Edit");
            edit.type = "button";
            edit.setAttribute("aria-label", `${draftOnly ? "Edit draft" : "Edit & send"}: ${suggestion.label}`);
            const copy = element("button", "button subtle-button", "Copy");
            copy.type = "button";
            copy.setAttribute("aria-label", `Copy prompt: ${suggestion.label}`);
            const copied = element("span", "muted");
            copied.setAttribute("role", "status");
            copy.onclick = async () => {
                try { await navigator.clipboard.writeText(suggestion.prompt); copied.textContent = "Copied"; }
                catch (failure) { error(`Could not copy: ${failure.message}. Open Edit to copy manually.`); }
            };
            actions.append(edit, copy, copied);
            const form = element("form", "prompt-editor");
            form.hidden = !saved.get(suggestion.id)?.open;
            const textarea = element("textarea");
            textarea.maxLength = 1500;
            textarea.required = true;
            textarea.rows = 3;
            textarea.setAttribute("aria-label", `Edit prompt: ${suggestion.label}`);
            textarea.value = saved.get(suggestion.id)?.text ?? suggestion.prompt;
            textarea.oninput = () => saved.set(suggestion.id, { text: textarea.value, open: true });
            const footer = element("div", "prompt-actions");
            const submit = element("button", "button primary", draftOnly ? "Use prompt" : "Send as you");
            submit.type = "submit";
            const cancel = element("button", "button subtle-button", "Cancel");
            cancel.type = "button";
            footer.append(submit, cancel);
            form.append(textarea, footer);
            function editing(open) {
                form.hidden = !open; send.hidden = open; actions.hidden = open;
                saved.set(suggestion.id, { text: textarea.value, open });
            }
            editing(!form.hidden);
            edit.onclick = () => { editing(true); textarea.focus(); };
            cancel.onclick = () => { textarea.value = suggestion.prompt; editing(false); edit.focus(); };
            form.onsubmit = event => {
                event.preventDefault();
                if (form.reportValidity()) void act("select", { id: suggestion.id, prompt: textarea.value });
            };
            card.append(send, actions, form);
            cards.append(card);
        }
        controls();
    }

    async function refresh() {
        const scope = view;
        if (!scope || scope.refreshing || blocked) return;
        scope.refreshing = true;
        try {
            const state = await request({ sessionId: scope.id, action: "state" });
            if (scope === view) {
                if (scope.disconnected) error();
                scope.disconnected = false;
                render(state);
            }
        } catch (failure) {
            if (scope === view) {
                scope.disconnected = true;
                if (scope.state) scope.state = { ...scope.state, available: false };
                controls();
                error(failure.message);
            }
        } finally { scope.refreshing = false; }
    }

    async function tick() {
        const scope = view;
        await refresh();
        if (scope === view && scope) timer = setTimeout(tick, 1200);
    }

    $("prompt-auto").onchange = () => { void act("enabled", { enabled: $("prompt-auto").checked }); };
    $("prompt-more").onclick = () => { void act("more"); };
    $("prompt-regenerate").onclick = () => { void act("regenerate"); };

    return {
        select(id) {
            if (id === view?.id) return;
            clearTimeout(timer);
            view = id ? { id, state: null } : null;
            $("prompt-panel").hidden = !id;
            cards.replaceChildren();
            error();
            $("prompt-status").hidden = false;
            $("prompt-status").textContent = "Loading suggestions...";
            controls();
            if (view) void tick();
        },
        setBlocked(value) { blocked = value; controls(); },
        sync: controls,
        hasDraft() { return submitting || settingsPanel.hasDraft() || !!cards.querySelector(".prompt-editor:not([hidden])"); },
    };
}
