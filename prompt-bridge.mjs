import { readProvider } from "./provider/registry.mjs";
import { FocusError } from "./model.mjs";

const paths = { state: "/api/state", enabled: "/api/enabled", regenerate: "/api/regenerate",
    more: "/api/more", select: "/api/select" };

export class PromptBridge {
    constructor({ authorize, directory, request = fetch, fallback }) {
        this.authorize = authorize;
        this.directory = directory;
        this.request = request;
        this.fallback = fallback;
    }

    async invoke(input) {
        const { sessionId, action = "state", providerId, revision, id, prompt, enabled } = input || {};
        if (typeof sessionId !== "string" || !sessionId || !Object.hasOwn(paths, action)) {
            throw new FocusError("invalid_suggestions_request", "Choose a session and a valid suggestion action.");
        }
        await this.authorize(sessionId);
        const provider = await readProvider(sessionId, this.directory);
        if (this.fallback && (!provider || (action !== "state" && this.fallback.owns(sessionId, providerId)))) {
            if (action === "enabled" && provider) await this.invoke({ sessionId, action, enabled, providerId: provider.providerId });
            return this.fallback.invoke(input);
        }
        if (!provider) {
            if (action !== "state") throw new FocusError("suggestions_unavailable", "This session's suggestion provider is not loaded.");
            return { sessionId, available: false, status: "unavailable",
                message: "Reload this session's extensions to enable suggestions.", suggestions: [] };
        }
        const mutating = action !== "state";
        if (mutating && providerId !== provider.providerId) {
            throw new FocusError("stale_suggestions", "The suggestion provider changed. Review the current cards.");
        }
        if (["regenerate", "more", "select"].includes(action) && !Number.isInteger(revision)) {
            throw new FocusError("invalid_suggestions_request", "A current suggestion revision is required.");
        }
        if (action === "enabled" && enabled !== null && typeof enabled !== "boolean") {
            throw new FocusError("invalid_suggestions_request", "Auto must be on, off, or the saved default.");
        }
        if (action === "select" && (typeof id !== "string" || !id ||
            (prompt !== undefined && (typeof prompt !== "string" || !prompt.trim() || prompt.length > 1500)))) {
            throw new FocusError("invalid_suggestions_request", "Choose a current prompt; edited prompts must contain 1 to 1,500 characters.");
        }
        const body = action === "enabled" ? { enabled } : action === "select"
            ? { id, revision, ...(prompt === undefined ? {} : { prompt }) } : { revision };
        let response, text;
        try {
            response = await this.request(`${provider.origin}${paths[action]}`, {
                method: mutating ? "POST" : "GET",
                headers: { "x-suggestions-token": provider.token, "x-suggestions-session": sessionId,
                    "x-suggestions-provider": provider.providerId, "x-suggestions-client": "focus",
                    ...(mutating ? { "Content-Type": "application/json" } : {}) },
                ...(mutating ? { body: JSON.stringify(body) } : {}),
                redirect: "error", signal: AbortSignal.timeout(mutating ? 45000 : 4000),
            });
            text = await response.text();
        } catch (error) {
            if (action === "state" && this.fallback && (!response || response.ok)) return this.fallback.invoke(input);
            throw new FocusError(action === "select" ? "suggestion_delivery_uncertain" : "suggestions_unavailable",
                action === "select" ? `Submission not confirmed. Check native chat before retrying. ${error.message}`
                    : `Suggestion provider unavailable: ${error.message}`);
        }
        if (text.length > 50000) throw new FocusError("invalid_suggestions_response", "The suggestion provider returned an oversized response.");
        let result;
        try { result = JSON.parse(text); }
        catch { throw new FocusError("invalid_suggestions_response", "The suggestion provider returned invalid JSON. Check native chat before retrying a submission."); }
        if (!response.ok) throw new FocusError("suggestion_action_failed", result.error || "Suggestion action failed.");
        if (result.sessionId !== sessionId || result.providerId !== provider.providerId) {
            throw new FocusError("invalid_suggestions_response", "Suggestion response belongs to a different session or provider.");
        }
        if (action !== "select" && (!Number.isInteger(result.revision) || !Array.isArray(result.suggestions) ||
            result.suggestions.length > 6 || result.suggestions.some(item => typeof item.id !== "string" ||
                typeof item.label !== "string" || item.label.length > 80 ||
                typeof item.prompt !== "string" || item.prompt.length > 1500))) {
            throw new FocusError("invalid_suggestions_response", "The suggestion provider returned invalid cards.");
        }
        if (this.fallback && ["waiting", "disabled"].includes(result.status) && !result.canRegenerate && action !== "select") {
            return this.fallback.invoke({ sessionId, action: "state" }, { enabled: result.enabled, enabledOverride: result.enabledOverride });
        }
        return { ...result, available: true, delivery: "native" };
    }
}
