import { open, readdir, stat } from "node:fs/promises";
import { basename, extname, join, relative, sep } from "node:path";

const skippedDirectories = new Set([".git", ".hg", ".svn", "node_modules", "bower_components", "dist", "build", "out",
    "target", "bin", "obj", "coverage", ".next", ".nuxt", ".cache", ".venv", "venv", "env", "__pycache__",
    ".pytest_cache", ".mypy_cache", ".tox", "vendor", "artifacts", ".idea", ".vs", ".vscode", ".gradle"]);
const sensitive = /^\.env|\.(pem|key|pfx|p12|crt|cer|jks|keystore|kdbx)$|id_rsa|id_ed25519|secret|credential|\.npmrc$|\.pypirc$|\.netrc$/i;
const manifestNames = new Set(["package.json", "plugin.json", "pyproject.toml", "setup.py", "setup.cfg", "Cargo.toml",
    "go.mod", "pom.xml", "build.gradle", "build.gradle.kts", "composer.json", "Gemfile", "mix.exs", "deno.json",
    "requirements.txt", "Directory.Build.props", "global.json", "pubspec.yaml", "Package.swift", "manifest.json"]);
const sourceExtensions = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".py", ".go", ".rs", ".cs", ".java",
    ".kt", ".swift", ".rb", ".php", ".c", ".cc", ".cpp", ".h", ".hpp", ".fs", ".scala", ".ex", ".dart", ".vue",
    ".svelte", ".ps1", ".sh", ".lua"]);
const entryName = /^(index|main|app|extension|server|cli|program|lib|mod|__main__|startup|plugin)\b/i;
const testName = /(\.|_|-)(test|spec)s?\.|\/tests?_|\/(__)?tests?(__)?\/|\/test-support\//i;
const limits = { entries: 5000, tree: 300, depth: 6, fileBytes: 512 * 1024, readme: 8000, document: 2500,
    documents: 4, manifest: 2000, manifests: 6, source: 1600, sources: 12, total: 42000 };

function bounded(text, max) {
    return text.length <= max ? text : `${text.slice(0, max - 16)}\n[...truncated]`;
}

async function readHead(path, max, signal) {
    signal?.throwIfAborted();
    const info = await stat(path);
    if (!info.isFile() || info.size > limits.fileBytes) return undefined;
    const handle = await open(path, "r");
    try {
        const buffer = Buffer.alloc(Math.min(info.size, max * 4));
        const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
        const text = buffer.subarray(0, bytesRead).toString("utf8");
        if (text.includes("\u0000")) return undefined;
        return bounded(text.replace(/\r\n/g, "\n").trim(), max);
    } finally { await handle.close(); }
}

async function walk(root, signal) {
    const files = [];
    let visited = 0;
    const queue = [[root, 0]];
    while (queue.length && visited < limits.entries) {
        signal?.throwIfAborted();
        const [directory, depth] = queue.shift();
        let entries;
        try { entries = await readdir(directory, { withFileTypes: true }); }
        catch (error) {
            if (directory === root) throw error;
            continue;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (++visited > limits.entries) break;
            // Symbolic links could leave the project, so they are never followed.
            if (entry.isSymbolicLink() || sensitive.test(entry.name)) continue;
            const path = join(directory, entry.name);
            if (entry.isDirectory()) {
                if (!skippedDirectories.has(entry.name) && !entry.name.startsWith(".") || entry.name === ".github") {
                    if (depth < limits.depth) queue.push([path, depth + 1]);
                }
            } else if (entry.isFile()) {
                files.push({ path, relative: relative(root, path).split(sep).join("/"), depth });
            }
        }
    }
    return { files, truncated: queue.length > 0 || visited >= limits.entries };
}

function sourceRank(file) {
    const name = basename(file.relative);
    return file.depth * 2 + (entryName.test(name) ? 0 : 3) + (file.relative.startsWith("src/") ? -1 : 0);
}

/** Reads a bounded, secret-avoiding digest of a local project for model input. */
export async function readProjectDigest(root, { signal } = {}) {
    if (typeof root !== "string" || !root.trim()) throw new Error("No project directory is available for this conversation.");
    if (!(await stat(root)).isDirectory()) throw new Error("The conversation's working directory is not a folder.");
    const { files, truncated } = await walk(root, signal);
    if (!files.length) throw new Error("The project folder has no readable files.");
    let budget = limits.total;
    const take = async (file, max) => {
        if (budget < 200) return undefined;
        const content = await readHead(file.path, Math.min(max, budget), signal).catch(() => undefined);
        if (!content) return undefined;
        budget -= content.length;
        return { path: file.relative, content };
    };
    const readme = files.find(file => file.depth === 0 && /^readme(\.(md|markdown|rst|txt))?$/i.test(basename(file.relative)));
    const documents = [];
    if (readme) {
        const item = await take(readme, limits.readme);
        if (item) documents.push(item);
    }
    const docs = files.filter(file => file !== readme && /\.(md|markdown|rst)$/i.test(file.relative) &&
        (file.depth === 0 ? /^(contributing|architecture|design|roadmap|overview|changelog)/i.test(basename(file.relative)) :
            /^docs?\//i.test(file.relative)))
        .sort((a, b) => a.depth - b.depth || a.relative.localeCompare(b.relative));
    for (const file of docs) {
        if (documents.length > limits.documents) break;
        const item = await take(file, limits.document);
        if (item) documents.push(item);
    }
    const manifests = [];
    for (const file of files.filter(file => file.depth <= 1 &&
        (manifestNames.has(basename(file.relative)) || /\.(csproj|fsproj)$/i.test(file.relative)))) {
        if (manifests.length >= limits.manifests) break;
        const item = await take(file, limits.manifest);
        if (item) manifests.push(item);
    }
    const sources = [];
    const candidates = files.filter(file => sourceExtensions.has(extname(file.relative).toLowerCase()) &&
        !testName.test(`/${file.relative}`) && !/\.min\./.test(file.relative))
        .sort((a, b) => sourceRank(a) - sourceRank(b) || a.relative.localeCompare(b.relative));
    for (const file of candidates) {
        if (sources.length >= limits.sources) break;
        const item = await take(file, limits.source);
        if (item) sources.push(item);
    }
    const tree = files.map(file => file.relative)
        .sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))
        .slice(0, limits.tree);
    return {
        name: basename(root),
        fileCount: files.length,
        treeTruncated: truncated || files.length > tree.length,
        tree,
        documents,
        manifests,
        sources,
    };
}
