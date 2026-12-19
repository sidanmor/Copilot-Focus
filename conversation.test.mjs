import assert from "node:assert/strict";
import test from "node:test";
import { renderConversation } from "./conversation.js";

function render(t, markdown) {
    function node(tag, value = "") {
        return {
            tag, value, style: {}, children: [],
            append(...children) { this.children.push(...children); },
            get textContent() { return this.value + this.children.map(child => child.textContent).join(""); },
            set textContent(text) { this.value = text; this.children = []; },
        };
    }
    globalThis.document = {
        createElement: tag => node(tag),
        createTextNode: text => node("#text", text),
    };
    t.after(() => { delete globalThis.document; });
    const target = node("article");
    renderConversation(target, markdown);
    return target;
}

test("renders Markdown tables with semantic headers, cell content, and column alignment", t => {
    const root = render(t, [
        "Name | **Status** | Count",
        ":--- | :---: | ---:",
        "| `A\\|B` | [Ready](https://example.com/) | 3 |",
        "| C | |",
        "",
        "After the table.",
    ].join("\n"));
    const [wrapper, paragraph] = root.children;
    const [table] = wrapper.children;
    assert.equal(table.tag, "table");
    const [head, body] = table.children;
    assert.deepEqual([head.tag, body.tag], ["thead", "tbody"]);
    const [header] = head.children;
    assert.deepEqual(header.children.map(cell => [cell.tag, cell.scope, cell.style.textAlign, cell.textContent]), [
        ["th", "col", "left", "Name"],
        ["th", "col", "center", "Status"],
        ["th", "col", "right", "Count"],
    ]);
    assert.deepEqual(body.children.map(row => row.children.map(cell => cell.textContent)), [
        ["A|B", "Ready", "3"], ["C", "", ""],
    ]);
    const [name, status] = body.children[0].children;
    assert.equal(name.children.find(child => child.tag === "code").textContent, "A|B");
    assert.equal(status.children.find(child => child.tag === "a").href, "https://example.com/");
    assert.equal(paragraph.textContent, "After the table.");
});

test("leaves fenced tables and invalid table delimiters as text", t => {
    const root = render(t, "```\n| A | B |\n| --- | --- |\n```\n\n| A | B |\n| --- |");
    assert.equal(root.children[0].children[1].textContent, "| A | B |\n| --- | --- |");
    assert.equal(root.children[1].textContent, "| A | B |\n| --- |");
});
