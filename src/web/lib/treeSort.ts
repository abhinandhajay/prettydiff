import { prepareFileTreeInput } from "@pierre/trees";

import type { ParsedFile } from "./types";

// A diff can delete `link` and add `link/a.ts`. The tree rejects a file and a
// folder that share a path, so the file's row gets a label of its own.
export function buildTreePaths(files: ParsedFile[]): Map<string, string> {
    const dirs = new Set<string>();
    for (const { path } of files) {
        for (let idx = path.indexOf("/"); idx !== -1; idx = path.indexOf("/", idx + 1)) {
            dirs.add(path.slice(0, idx));
        }
    }
    const taken = new Set([...dirs, ...files.map((f) => f.path)]);
    const treePaths = new Map<string, string>();
    for (const { path } of files) {
        let treePath = path;
        if (dirs.has(path)) while (taken.has(treePath)) treePath += " (file)";
        taken.add(treePath);
        treePaths.set(path, treePath);
    }
    return treePaths;
}

/** Puts files in the order the sidebar tree lists them. */
export function sortFilesForTree(files: ParsedFile[]): ParsedFile[] {
    const treePaths = buildTreePaths(files);
    const { paths } = prepareFileTreeInput([...treePaths.values()]);
    const position = new Map(paths.map((path, index) => [path, index]));
    const positionOf = (file: ParsedFile) => position.get(treePaths.get(file.path)!)!;
    return [...files].sort((a, b) => positionOf(a) - positionOf(b));
}
