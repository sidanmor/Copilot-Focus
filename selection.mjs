export const isIncluded = (settings, id) => settings.sessions[id]?.included ?? settings.defaultIncluded;

export function selectionTree(sessions) {
    const result = [], visited = new Set();
    const ids = new Set(sessions.map(item => item.id));
    function visit(item, depth) {
        if (visited.has(item.id)) return;
        visited.add(item.id);
        result.push({ ...item, depth });
        for (const child of sessions.filter(value => value.parentId === item.id)) visit(child, depth + 1);
    }
    for (const item of sessions.filter(value => !ids.has(value.parentId))) visit(item, 0);
    for (const item of sessions) visit(item, 0);
    return result;
}

export function descendantIds(id, sessions) {
    const ids = new Set([id]);
    for (;;) {
        const before = ids.size;
        for (const item of sessions) if (ids.has(item.parentId)) ids.add(item.id);
        if (before === ids.size) return ids;
    }
}
