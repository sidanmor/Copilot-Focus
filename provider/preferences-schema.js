export const suggestionTopics = [
    ["implementation", "Next implementation steps"],
    ["tests", "Tests and validation"],
    ["explanation", "Code explanation"],
    ["cleanup", "Refactoring and cleanup"],
    ["documentation", "Documentation"],
    ["alternatives", "Alternative approaches"],
];

export const defaultSuggestionSettings = () => ({
    revision: 0, topics: ["implementation", "tests"], guidance: "", model: "auto",
    generateAutomatically: true, openAutomatically: true,
});

export function validateSuggestionSettings(value) {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        Object.keys(value).length !== 6 || Object.keys(value).some(key => !Object.hasOwn(defaultSuggestionSettings(), key)) ||
        !Number.isSafeInteger(value.revision) || value.revision < 0 || value.revision >= Number.MAX_SAFE_INTEGER ||
        !Array.isArray(value.topics) || value.topics.length > suggestionTopics.length ||
        new Set(value.topics).size !== value.topics.length ||
        value.topics.some(topic => !suggestionTopics.some(([id]) => id === topic)) ||
        typeof value.guidance !== "string" || value.guidance.length > 2000 ||
        typeof value.model !== "string" || !value.model.trim() || value.model.length > 200 ||
        typeof value.generateAutomatically !== "boolean" || typeof value.openAutomatically !== "boolean") {
        throw Object.assign(new Error("Choose valid suggestion settings: known topics, guidance up to 2,000 characters, a model and on/off defaults."),
            { code: "invalid_settings", status: 400 });
    }
    return value;
}
