import { randomUUID } from "node:crypto";
import { defaultSuggestionSettings } from "./preferences-schema.js";
import { SuggestionError } from "./suggestions.mjs";

export const maxFeatureCards = 6;
const limits = { mission: 300, title: 80, pitch: 400, value: 300, prompt: 1500 };

function normalized(text) {
    return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

export function parseFeatures(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).some(key => !["mission", "features"].includes(key)) ||
        typeof value.mission !== "string" ||
        !Array.isArray(value.features) || value.features.length > 3) {
        throw new Error("Expected a project mission and zero to three features.");
    }
    return {
        mission: value.mission.trim().slice(0, limits.mission),
        features: value.features.map(item => {
            if (!item || typeof item !== "object" || Array.isArray(item) ||
                Object.keys(item).some(key => !["title", "pitch", "value", "prompt"].includes(key)) ||
                ["title", "pitch", "value", "prompt"].some(key =>
                    typeof item[key] !== "string" || !item[key].trim() || item[key].length > limits[key])) {
                throw new Error("Each feature must contain a short title, pitch, value and implementation prompt.");
            }
            return { title: item.title.trim(), pitch: item.pitch.trim(), value: item.value.trim(), prompt: item.prompt.trim() };
        }),
    };
}

/** On-demand, project-level feature ideas. Unlike prompt cards, they survive new conversation turns. */
export class FeatureController {
    constructor({ readProject, generate, send, readActivity, readSettings, notify = async () => {} }) {
        this.readProject = readProject;
        this.generate = generate;
        this.send = send;
        this.readActivity = readActivity;
        this.readSettings = readSettings;
        this.notify = notify;
        this.revision = 0;
        this.epoch = 0;
        this.status = "idle";
        this.message = "Read this project and suggest new features that fit its mission.";
        this.mission = "";
        this.features = [];
    }

    get busy() { return ["reading", "generating", "sending"].includes(this.status); }

    snapshot() {
        return {
            revision: this.revision, status: this.status, message: this.message, mission: this.mission,
            canGenerate: !this.busy && !this.disposed,
            canAddMore: !this.busy && !this.disposed && this.features.length > 0 && this.features.length < maxFeatureCards,
            features: this.features.map(item => ({ ...item })),
        };
    }

    update(status, message, changes = {}) {
        this.status = status;
        this.message = message;
        Object.assign(this, changes);
        this.revision++;
    }

    /** Starts generation in the background and returns immediately; the UI polls snapshot(). */
    start({ revision, append = false }) {
        if (revision !== this.revision || this.busy || this.disposed) {
            throw new SuggestionError("Feature ideas changed or are already being generated. Try again.");
        }
        if (append && (!this.features.length || this.features.length >= maxFeatureCards)) {
            throw new SuggestionError(`More features requires existing ideas and fewer than ${maxFeatureCards} cards.`);
        }
        const epoch = ++this.epoch;
        const abort = new AbortController();
        this.abort = abort;
        const existing = append ? this.features : [];
        this.update("reading", "Reading project files to understand its mission...", append ? {} : { features: [], mission: "" });
        this.generation = this.run({ epoch, abort, existing, append });
        return this.snapshot();
    }

    async run({ epoch, abort, existing, append }) {
        try {
            const preferences = this.readSettings ? await this.readSettings() : defaultSuggestionSettings();
            if (!append || !this.project) this.project = await this.readProject(abort.signal);
            if (epoch !== this.epoch) return;
            this.update("generating", append ? "Thinking of more distinct features..." : "Thinking of new features for this project...");
            const maxFeatures = Math.min(3, maxFeatureCards - existing.length);
            const result = parseFeatures(await this.generate(this.project, abort.signal, undefined, {
                existingFeatures: existing.map(({ title, pitch }) => ({ title, pitch })), maxFeatures, preferences,
            }));
            if (epoch !== this.epoch) return;
            const seen = new Set(existing.map(item => normalized(item.title)));
            const additions = result.features.filter(item => {
                const key = normalized(item.title);
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            }).slice(0, maxFeatures).map(item => ({ ...item, id: randomUUID() }));
            const features = [...existing, ...additions];
            const mission = this.mission || result.mission;
            const message = append ?
                (additions.length ? `Added ${additions.length} more ${additions.length === 1 ? "feature" : "features"} (${features.length}/${maxFeatureCards}).` :
                    "No additional distinct features were found. Existing ideas are unchanged.") :
                (features.length ? "Send a feature to ask the agent to build it, or Edit it first." : "No strong new feature ideas were found for this project.");
            this.update(features.length ? "ready" : "empty", message, { features, mission });
        } catch (error) {
            if (epoch !== this.epoch) return;
            this.update("error", `Feature ideas unavailable: ${error.message}`, { features: existing });
            await this.notify(this.message);
        } finally {
            if (this.abort === abort) this.abort = undefined;
        }
    }

    async select({ id, revision, prompt }) {
        if (this.busy || revision !== this.revision) {
            throw new SuggestionError("These feature ideas changed. Try again.");
        }
        const item = this.features.find(feature => feature.id === id);
        if (!item) throw new SuggestionError("Unknown feature.", 400);
        if (prompt !== undefined && (typeof prompt !== "string" || !prompt.trim() || prompt.length > limits.prompt)) {
            throw new SuggestionError("Edited prompts must contain 1 to 1500 characters.", 400);
        }
        const activity = await this.readActivity?.();
        if (activity?.hasActiveWork || activity?.abortable) {
            throw new SuggestionError("Wait for the agent to finish before sending a feature request.");
        }
        const previous = this.status;
        this.update("sending", "Sending the feature request...");
        try {
            const messageId = await this.send(prompt === undefined ? item.prompt : prompt);
            this.update("ready", `Sent “${item.title}” to this conversation.`);
            return { messageId };
        } catch (error) {
            this.update(previous,
                `Submission could not be confirmed: ${error.message}. Check the conversation before sending again.`);
            await this.notify(`Feature request submission could not be confirmed: ${error.message}`);
            throw new SuggestionError("Submission could not be confirmed. Check the conversation before sending again.", 502);
        }
    }

    dispose() {
        this.disposed = true;
        this.epoch++;
        this.abort?.abort();
    }
}
