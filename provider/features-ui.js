// Renders the project-level "Next features" section of the Next prompts canvas.
export function createFeatureSection({ request, showError }) {
    const section = document.querySelector("#features-section");
    const status = document.querySelector("#features-status");
    const mission = document.querySelector("#features-mission");
    const list = document.querySelector("#features");
    const generate = document.querySelector("#features-generate");
    const more = document.querySelector("#features-more");
    let state;
    let pending = false;
    let connected = false;
    let renderedRevision = -1;

    function syncControls() {
        const generating = ["reading", "generating"].includes(state?.status);
        generate.textContent = state?.features.length || state?.status === "empty" ? "New ideas" :
            state?.status === "error" ? "Retry" : "Suggest features";
        generate.disabled = pending || !connected || !state?.canGenerate;
        more.hidden = !state?.features.length && !generating;
        more.disabled = pending || !connected || !state?.canAddMore;
        section.setAttribute("aria-busy", String(generating));
        for (const control of list.querySelectorAll("button, textarea")) {
            control.disabled = pending || !connected || !["ready", "empty", "error"].includes(state?.status);
        }
    }

    async function act(path, body) {
        if (pending) return;
        pending = true;
        syncControls();
        try { render(await request(path, body)); }
        catch (failure) { showError(failure.message); }
        finally {
            pending = false;
            await refresh();
        }
    }

    function button(text, className, label) {
        const element = document.createElement("button");
        element.type = "button";
        element.className = className;
        element.textContent = text;
        if (label) element.setAttribute("aria-label", label);
        return element;
    }

    function card(feature) {
        const article = document.createElement("article");
        article.className = "card feature-card";
        article.dataset.featureId = feature.id;
        const body = document.createElement("div");
        body.className = "feature-body";
        const title = document.createElement("strong");
        title.textContent = feature.title;
        const pitch = document.createElement("p");
        pitch.className = "feature-pitch";
        pitch.textContent = feature.pitch;
        const value = document.createElement("p");
        value.className = "feature-value";
        value.textContent = feature.value;
        const details = document.createElement("details");
        details.className = "feature-prompt";
        const summary = document.createElement("summary");
        summary.textContent = "Implementation prompt";
        const prompt = document.createElement("p");
        prompt.className = "prompt";
        prompt.textContent = feature.prompt;
        details.append(summary, prompt);
        body.append(title, pitch, value, details);
        const input = () => ({ id: feature.id, revision: state.revision });
        const actions = document.createElement("div");
        actions.className = "card-actions";
        const send = button("Build it", "primary", `Send feature request: ${feature.title}`);
        const edit = button("Edit", "secondary", "Edit & send feature request");
        const copy = button("Copy", "secondary", `Copy feature prompt: ${feature.title}`);
        const copyResult = document.createElement("span");
        copyResult.className = "copy-result";
        copyResult.setAttribute("role", "status");
        actions.append(send, edit, copy, copyResult);
        send.addEventListener("click", () => { void act("/api/features/select", input()); });
        copy.addEventListener("click", async () => {
            copyResult.textContent = "";
            try {
                await navigator.clipboard.writeText(feature.prompt);
                copyResult.textContent = "Copied.";
            } catch (failure) {
                showError(`Could not copy: ${failure.message}. Open the implementation prompt to copy it manually.`);
            }
        });
        const form = document.createElement("form");
        form.className = "editor";
        form.hidden = true;
        const label = document.createElement("label");
        label.textContent = "Edit feature request";
        const textarea = document.createElement("textarea");
        textarea.value = feature.prompt;
        textarea.maxLength = 1500;
        textarea.required = true;
        textarea.rows = 6;
        label.append(textarea);
        const editorActions = document.createElement("div");
        editorActions.className = "editor-actions";
        const submit = button("Send", "primary", "Send edited feature request");
        submit.type = "submit";
        const cancel = button("Cancel", "secondary");
        editorActions.append(submit, cancel);
        form.append(label, editorActions);
        edit.addEventListener("click", () => {
            body.hidden = true;
            actions.hidden = true;
            form.hidden = false;
            textarea.focus();
        });
        cancel.addEventListener("click", () => {
            textarea.value = feature.prompt;
            form.hidden = true;
            body.hidden = false;
            actions.hidden = false;
            edit.focus();
        });
        form.addEventListener("submit", event => {
            event.preventDefault();
            if (form.reportValidity()) void act("/api/features/select", { ...input(), prompt: textarea.value });
        });
        article.append(body, actions, form);
        return article;
    }

    function render(next) {
        if (!next || !Number.isInteger(next.revision) || (state && next.revision < state.revision)) return;
        state = next;
        if (state.revision !== renderedRevision) {
            renderedRevision = state.revision;
            status.textContent = state.message;
            mission.hidden = !state.mission;
            mission.textContent = state.mission ? `Mission: ${state.mission}` : "";
            const retained = new Set(state.features.map(feature => feature.id));
            for (const element of [...list.children]) if (!retained.has(element.dataset.featureId)) element.remove();
            const existing = new Set([...list.children].map(element => element.dataset.featureId));
            for (const feature of state.features) if (!existing.has(feature.id)) list.append(card(feature));
        }
        syncControls();
    }

    async function refresh() {
        try {
            const next = await request("/api/features");
            connected = true;
            section.hidden = false;
            render(next);
        } catch (failure) {
            connected = false;
            // Older providers do not expose feature ideas; keep the section out of the way.
            if (/Feature suggestions are unavailable|Not found/.test(failure.message)) section.hidden = true;
            syncControls();
        }
    }

    generate.addEventListener("click", () => {
        if (state) void act("/api/features/generate", { revision: state.revision });
    });
    more.addEventListener("click", () => {
        if (state) void act("/api/features/generate", { revision: state.revision, append: true });
    });
    return { refresh };
}
