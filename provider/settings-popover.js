export function bindSettingsPopover({ container, toggle, onOpen }) {
    container.setAttribute("popover", "auto");
    toggle.setAttribute("popovertarget", container.id);
    toggle.setAttribute("aria-controls", container.id);
    toggle.setAttribute("aria-expanded", "false");

    function position() {
        const anchor = toggle.getBoundingClientRect();
        const width = Math.min(420, innerWidth - 28);
        const top = Math.max(14, Math.min(anchor.bottom + 6, innerHeight - 14));
        const bottom = Math.max(14, Math.min(innerHeight - anchor.top + 6, innerHeight - 14));
        const below = innerHeight - top - 14, above = innerHeight - bottom - 14;
        const down = below >= Math.min(320, innerHeight / 2) || below >= above;
        container.style.left = `${Math.max(14, Math.min(anchor.right - width, innerWidth - width - 14))}px`;
        container.style.top = down ? `${top}px` : "auto";
        container.style.bottom = down ? "auto" : `${bottom}px`;
        container.style.setProperty("--settings-available-height", `${down ? below : above}px`);
    }

    container.addEventListener("beforetoggle", event => {
        const open = event.newState === "open";
        toggle.setAttribute("aria-expanded", String(open));
        if (open) {
            position();
            window.addEventListener("resize", position);
            window.addEventListener("scroll", position, true);
        } else {
            window.removeEventListener("resize", position);
            window.removeEventListener("scroll", position, true);
        }
    });
    container.addEventListener("toggle", event => {
        if (event.newState === "open") onOpen();
        else if (document.activeElement === document.body || container.contains(document.activeElement)) {
            toggle.focus({ preventScroll: true });
        }
    });
}
