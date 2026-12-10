import { decodeTool, FocusError } from "./model.mjs";

export function createToolBridge(session) {
    let metadataPromise;

    async function metadata() {
        if (!metadataPromise) {
            metadataPromise = (async () => {
                let result = await session.rpc.tools.getCurrentMetadata();
                if (result.tools === null) {
                    await session.rpc.tools.initializeAndValidate();
                    result = await session.rpc.tools.getCurrentMetadata();
                }
                return result.tools || [];
            })();
        }
        const pending = metadataPromise;
        try { return await pending; }
        finally { if (metadataPromise === pending) metadataPromise = undefined; }
    }

    function unavailable(name) {
        if (name === "session_store_sql") return new FocusError("history_unavailable",
            "The local conversation history tool is not registered in this runtime. Use Open chat for authoritative messages.");
        if (name === "calendar-GetUserDateAndTimeZoneSettings") return new FocusError("working_hours_unavailable",
            "The working-hours settings tool is not registered. No working-time budget is assumed.");
        return new FocusError(name === "calendar-ListCalendarView" ? "calendar_unavailable" : "app_tools_unavailable",
            name === "calendar-ListCalendarView"
                ? "The calendar tool is not registered in this runtime. Calendar availability is unknown."
                : "Desktop session controls are not registered in this runtime. Use Open chat for conversation actions. Live monitoring can continue through another app-connected runtime.");
    }

    function resolve(tools, name) {
        const exact = tools.find(tool => tool.name === name);
        const matches = exact ? [exact] : tools.filter(tool =>
            tool.namespacedName === name
            || tool.name.endsWith(`.${name}`) || tool.name.endsWith(`__${name}`) || tool.name.endsWith(`-${name}`)
            || (name.startsWith("calendar-") && tool.mcpToolName === name.slice("calendar-".length)
                && /calendar/i.test(tool.mcpServerName || "")));
        if (matches.length > 1) throw new FocusError("ambiguous_tool", `More than one registered tool matches '${name}'. No call was made.`);
        return matches[0];
    }

    return {
        async availability(names) {
            const tools = await metadata();
            const missing = names.filter(name => !resolve(tools, name));
            return { available: missing.length === 0, missing };
        },
        async execute(name, args) {
            const tools = await metadata();
            const resolved = resolve(tools, name);
            if (!resolved) throw unavailable(name);
            try {
                return decodeTool(await session.rpc.tools.execute({ name: resolved.name, arguments: args }));
            } catch (error) {
                // Registration can change between the metadata read and invocation.
                if (/^Tool '[^']+' does not exist\.$/.test(error.message)) throw unavailable(name);
                throw error;
            }
        },
    };
}
