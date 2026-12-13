import { randomUUID } from "node:crypto";
import { digest } from "./attention.mjs";
import { FocusError } from "./model.mjs";
import { SuggestionController } from "./provider/suggestions.mjs";
import { generateSuggestions } from "./provider/generate.mjs";
import { focusSession, rankedChoices } from "./navigation.mjs";

function contextKey(state, id) {
    const item = focusSession(state, id);
    if (!item) throw new FocusError("stale_selection", "Select a session in the current Focus family.");
    return { item, key: digest([item.id, item.status, item.updatedAt, item.attentionKind, item.question,
        rankedChoices(state).find(value => value.sessionId === id)?.evidence]) };
}

export class FocusSuggestions {
    constructor({ readState, readConversation, generate = generateSuggestions, readSettings }) {
        this.readState = readState;
        this.readConversation = readConversation;
        this.generate = generate;
        this.readSettings = readSettings;
        this.entries = new Map();
    }

    owns(id, providerId) { return this.entries.get(id)?.providerId === providerId; }

    async invoke(input, options = {}) {
        const { enabled } = options;
        const { sessionId, action = "state", providerId, revision } = input;
        const state = await this.readState();
        const { item, key } = contextKey(state, sessionId);
        let entry = this.entries.get(sessionId);
        if (action !== "state" && (!entry || entry.providerId !== providerId)) {
            throw new FocusError("stale_suggestions", "The suggestion source changed. Review the current cards.");
        }
        if (!entry) {
            entry = { providerId: randomUUID(), key: null, usedAt: Date.now() };
            const controller = new SuggestionController({
                sessionId,
                readSettings: this.readSettings,
                readContext: async () => {
                    const context = await this.readConversation(sessionId);
                    if (!context.available) throw new Error("No readable completed exchange. Open chat for current messages.");
                    return context.messages.map(message => ({ type: `${message.role}.message`,
                        data: { content: message.content, ...(message.source ? { source: message.source } : {}) } }));
                },
                generate: async (...args) => {
                    const submitted = entry.key;
                    const result = await this.generate(...args);
                    const current = contextKey(await this.readState(), sessionId);
                    if (current.key !== submitted) controller.invalidate();
                    return result;
                },
                send: async () => { throw new FocusError("native_send_unavailable", "Use the draft composer or Open chat to send this prompt."); },
                notify: async () => {},
            });
            entry.controller = controller;
            this.entries.set(sessionId, entry);
            if (this.entries.size > 8) {
                const oldest = [...this.entries].filter(([id]) => id !== sessionId).sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
                oldest[1].controller.dispose(); this.entries.delete(oldest[0]);
            }
        }
        entry.usedAt = Date.now();
        const controller = entry.controller;
        if (this.readSettings) await controller.syncSettings();
        if (Object.hasOwn(options, "enabledOverride") && options.enabledOverride !== undefined) {
            if (controller.enabledOverride !== options.enabledOverride) controller.setEnabled(options.enabledOverride);
        } else if (typeof enabled === "boolean" && controller.enabled !== enabled) controller.setEnabled(enabled);
        if (entry.key !== key) {
            entry.key = key;
            controller.invalidate();
            if (item.status !== "busy" || item.attentionKind) {
                entry.lastAttempt = Date.now();
                entry.work = controller.complete().catch(error => controller.update("error", `Suggestions unavailable: ${error.message}`));
            }
        } else if (action === "state" && controller.enabled && controller.status === "error" && !controller.context
            && Date.now() - entry.lastAttempt >= 10000) {
            entry.lastAttempt = Date.now();
            entry.work = controller.regenerate({ revision: controller.revision })
                .catch(error => controller.update("error", `Suggestions unavailable: ${error.message}`));
        }
        if (action === "enabled") {
            if (input.enabled !== null && typeof input.enabled !== "boolean") throw new FocusError("invalid_suggestions_request", "Auto must be on, off, or the saved default.");
            controller.setEnabled(input.enabled);
        } else if (action === "regenerate" || action === "more") {
            await (action === "more" ? controller.moreIdeas({ revision }) : controller.regenerate({ revision }));
        } else if (action === "select") {
            const snapshot = controller.snapshot();
            const card = snapshot.suggestions.find(value => value.id === input.id);
            if (!card || revision !== snapshot.revision || !["ready", "error"].includes(snapshot.status) || controller.busy) {
                throw new FocusError("stale_suggestions", "These draft suggestions are no longer current.");
            }
            if (input.prompt !== undefined && (typeof input.prompt !== "string" || !input.prompt.trim() || input.prompt.length > 1500)) {
                throw new FocusError("invalid_suggestions_request", "Edited prompts must contain 1 to 1,500 characters.");
            }
            return { sessionId, providerId: entry.providerId, delivery: "draft", prompt: input.prompt ?? card.prompt };
        } else if (action !== "state") throw new FocusError("invalid_suggestions_request", "Choose a valid suggestion action.");
        return { ...controller.snapshot(), available: true, providerId: entry.providerId, delivery: "draft" };
    }

    async syncSettings() { await Promise.all([...this.entries.values()].map(entry => entry.controller.syncSettings())); }

    dispose() { for (const entry of this.entries.values()) entry.controller.dispose(); }
}
