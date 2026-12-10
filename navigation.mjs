export function rankedChoices(state) {
    return state?.ranked ?? (state?.choice ? [state.choice] : []);
}

export function priorityView(state, sessionId) {
    const choice = rankedChoices(state).find(item => item.sessionId === sessionId);
    if (!choice) return state;
    const family = state.families?.[choice.rootId] || (choice.rootId === state.choice?.rootId ? state.family : null);
    return family ? { ...state, choice, family } : state;
}

export function focusSession(state, id) {
    if (!state || state.stale || state.settingsPending) return;
    const current = state.family?.find(item => item.id === id);
    if (current) return current;
    for (const root of new Set(rankedChoices(state).map(item => item.rootId))) {
        const item = state.families?.[root]?.find(value => value.id === id);
        if (item) return item;
    }
}
