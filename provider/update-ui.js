export function createUpdateBanner({ container, read, dismiss }) {
    const title = document.createElement("strong");
    const detail = document.createElement("p");
    const command = document.createElement("code");
    const notes = document.createElement("a");
    notes.textContent = "Release notes";
    notes.target = "_blank";
    notes.rel = "noopener noreferrer";
    const copy = document.createElement("button");
    copy.type = "button";
    copy.textContent = "Copy update command";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Dismiss";
    close.setAttribute("aria-label", "Dismiss update notification");
    const actions = document.createElement("div");
    actions.className = "plugin-update-actions";
    actions.append(notes, copy, close);
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const error = document.createElement("p");
    error.className = "plugin-update-error";
    error.setAttribute("role", "status");
    container.append(title, detail, command, actions, status, error);
    let update, pending = false, sequence = 0, timer, stopped = false;

    function render(state) {
        if (update?.version !== state.update?.version) status.textContent = "";
        update = state.update;
        container.hidden = !update && !state.error;
        for (const element of [title, detail, command, actions]) element.hidden = !update;
        error.hidden = !state.error;
        error.textContent = state.error || "";
        if (update) {
            title.textContent = `Focus v${update.version} is available`;
            detail.textContent = `Installed v${state.installedVersion}. After updating, reload extensions in existing sessions or restart Copilot Desktop.`;
            command.textContent = update.command;
            notes.href = update.url;
        }
    }

    function showError(failure) {
        container.hidden = false;
        error.hidden = false;
        error.textContent = `Plugin update notification: ${failure.message}`;
    }

    copy.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(command.textContent);
            status.textContent = "Update command copied.";
        } catch (failure) {
            status.textContent = `Could not copy: ${failure.message}. Select the command above to copy it manually.`;
        }
    });
    close.addEventListener("click", async () => {
        if (pending || !update) return;
        pending = true;
        close.disabled = true;
        const request = ++sequence;
        try {
            const state = await dismiss(update.version);
            if (request === sequence) render(state);
        } catch (failure) { showError(failure); }
        finally { pending = false; close.disabled = false; }
    });
    async function poll() {
        if (!pending) {
            const request = ++sequence;
            try {
                const state = await read();
                if (request === sequence) render(state);
            } catch (failure) { if (request === sequence) showError(failure); }
        }
        if (!stopped) timer = setTimeout(poll, 5000);
    }
    window.addEventListener("pagehide", () => { stopped = true; clearTimeout(timer); }, { once: true });
    render({ update: null, error: null });
    void poll();
}
