export function conversationLink(value) {
    try {
        const url = new URL(value);
        return ["https:", "http:", "ghapp:"].includes(url.protocol) ? url.href : null;
    } catch { return null; }
}

function inline(target, text, depth = 0) {
    if (depth > 6) { target.append(document.createTextNode(text)); return; }
    const pattern = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)|(?:https?:\/\/|ghapp:\/\/)[^\s<>"'`]+|\*([^*\n]+)\*/g;
    let start = 0;
    for (const match of text.matchAll(pattern)) {
        target.append(document.createTextNode(text.slice(start, match.index)));
        const token = match[0];
        let element;
        if (match[1]) {
            element = document.createElement("code");
            element.textContent = match[1];
        } else if (match[2] || match[5]) {
            element = document.createElement(match[2] ? "strong" : "em");
            inline(element, match[2] || match[5], depth + 1);
        } else {
            let raw = match[4] || token.replace(/[.,;:!?]+$/, "");
            if (!match[4]) while (raw.endsWith(")") && (raw.match(/\)/g)?.length || 0) > (raw.match(/\(/g)?.length || 0)) raw = raw.slice(0, -1);
            const href = conversationLink(raw);
            if (href) {
                element = document.createElement("a");
                element.href = href; element.target = "_blank"; element.rel = "noopener noreferrer";
                element.textContent = match[3] || raw;
                target.append(element);
                if (!match[4]) target.append(document.createTextNode(token.slice(raw.length)));
            } else target.append(document.createTextNode(token));
        }
        if (match[1] || match[2] || match[5]) target.append(element);
        start = match.index + token.length;
    }
    target.append(document.createTextNode(text.slice(start)));
}

function tableCells(line) {
    const text = line.trim();
    const cells = [""];
    let start = 0, lastPipe = -1;
    for (const match of text.matchAll(/\\[\\|]|\|/g)) {
        cells[cells.length - 1] += text.slice(start, match.index);
        if (match[0] === "|") {
            cells.push("");
            lastPipe = match.index;
        } else {
            cells[cells.length - 1] += match[0] === "\\|" ? "|" : match[0];
        }
        start = match.index + match[0].length;
    }
    cells[cells.length - 1] += text.slice(start);
    if (lastPipe >= 0 && text[0] === "|") cells.shift();
    if (lastPipe >= 0 && lastPipe === text.length - 1) cells.pop();
    return { cells: cells.map(cell => cell.trim()), hasPipe: lastPipe >= 0 };
}

function tableHeader(line, delimiter) {
    if (!delimiter || /^(?: {4}|\t)/.test(line) || /^(?: {4}|\t)/.test(delimiter)) return;
    const header = tableCells(line);
    if (!header.hasPipe || !header.cells.length) return;
    const { cells } = tableCells(delimiter);
    if (header.cells.length !== cells.length || !cells.every(cell => /^:?-+:?$/.test(cell))) return;
    return {
        cells: header.cells,
        alignments: cells.map(cell => cell.endsWith(":") ?
            (cell.startsWith(":") ? "center" : "right") : (cell.startsWith(":") ? "left" : "")),
    };
}

function renderTable(target, header, lines, start) {
    const wrapper = document.createElement("div");
    wrapper.className = "markdown-table";
    wrapper.tabIndex = 0;
    const table = document.createElement("table");
    const head = document.createElement("thead"), body = document.createElement("tbody");
    function appendRow(section, tag, cells) {
        const row = document.createElement("tr");
        header.alignments.forEach((alignment, index) => {
            const cell = document.createElement(tag);
            if (tag === "th") cell.scope = "col";
            if (alignment) cell.style.textAlign = alignment;
            inline(cell, cells[index] ?? "");
            row.append(cell);
        });
        section.append(row);
    }
    appendRow(head, "th", header.cells);
    let index = start;
    while (index < lines.length && lines[index].trim() &&
        !/^\s*(?:`{3,}|~{3,}|>|#{1,6}\s|(?:[-+*]|\d+[.)])\s|(?:-\s*){3,}$|(?:\*\s*){3,}$|(?:_\s*){3,}$)/.test(lines[index])) {
        appendRow(body, "td", tableCells(lines[index]).cells);
        index++;
    }
    table.append(head, body); wrapper.append(table); target.append(wrapper);
    return index;
}

export function renderConversation(target, text) {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    let paragraph = [], list;
    function flush() {
        if (!paragraph.length) return;
        const p = document.createElement("p");
        inline(p, paragraph.join("\n"));
        target.append(p); paragraph = [];
    }
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index];
        const fence = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
        const heading = /^(#{1,6})\s+(.+)$/.exec(line);
        const bullet = /^\s*(?:([-+*])|\d+[.)])\s+(.+)$/.exec(line);
        const table = !paragraph.length && !fence && !heading && !bullet && !/^>/.test(line)
            ? tableHeader(line, lines[index + 1]) : undefined;
        if (fence) {
            flush(); list = null;
            const content = [];
            const closing = new RegExp(`^\\s{0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
            while (++index < lines.length && !closing.test(lines[index])) content.push(lines[index]);
            const block = document.createElement("div"); block.className = "code-block";
            const header = document.createElement("div"); header.className = "code-heading";
            const language = document.createElement("span"); language.textContent = fence[2].trim() || "Code";
            const copy = document.createElement("button"); copy.type = "button";
            copy.className = "button subtle-button"; copy.textContent = "Copy";
            copy.onclick = async () => {
                try { await navigator.clipboard.writeText(content.join("\n")); copy.textContent = "Copied"; }
                catch { copy.textContent = "Copy failed"; }
            };
            const pre = document.createElement("pre"), code = document.createElement("code");
            code.textContent = content.join("\n");
            pre.append(code); header.append(language, copy); block.append(header, pre); target.append(block);
        } else if (heading) {
            flush(); list = null;
            const h = document.createElement(`h${Math.min(4, heading[1].length + 1)}`);
            inline(h, heading[2]); target.append(h);
        } else if (bullet) {
            flush();
            const tag = bullet[1] ? "UL" : "OL";
            if (list?.tagName !== tag) { list = document.createElement(tag); target.append(list); }
            const item = document.createElement("li"); inline(item, bullet[2]); list.append(item);
        } else if (/^>\s?/.test(line)) {
            flush(); list = null;
            const quote = document.createElement("blockquote"); inline(quote, line.replace(/^>\s?/, "")); target.append(quote);
        } else if (table) {
            list = null;
            index = renderTable(target, table, lines, index + 2) - 1;
        } else if (!line.trim()) { flush(); list = null; }
        else { if (list) list = null; paragraph.push(line); }
    }
    flush();
}
