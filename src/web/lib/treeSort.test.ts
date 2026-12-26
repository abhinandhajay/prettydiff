import { describe, expect, it } from "bun:test";

import { FileTreePanelContent } from "@/components/FileTreeSidebar";
import { sortFilesForTree } from "@/lib/treeSort";
import { render, waitFor } from "@testing-library/react";
import { createElement } from "react";

import type { ParsedFile } from "@/lib/types";

function file(path: string): ParsedFile {
    return { path, status: "modified", additions: 0, deletions: 0, rawPatch: "" };
}

async function sidebarOrder(files: ParsedFile[]): Promise<string[]> {
    const { container } = render(
        createElement(FileTreePanelContent, { files, activePath: null, onScrollTo: () => {} }),
    );
    return waitFor(() => {
        const rows = [...container.querySelectorAll("*")].flatMap((el) => [
            ...(el.shadowRoot?.querySelectorAll<HTMLElement>('[data-item-type="file"]') ?? []),
        ]);
        expect(rows).toHaveLength(files.length);
        return rows.map((row) => row.dataset.itemPath!.replace(" (file)", ""));
    });
}

describe("sortFilesForTree", () => {
    it("returns a new sorted array without mutating the input", () => {
        const files = [file("src/z.ts"), file("a.ts"), file("src/a.ts")];
        const sorted = sortFilesForTree(files);
        expect(sorted).not.toBe(files);
        expect(sorted.map((f) => f.path)).toEqual(["src/a.ts", "src/z.ts", "a.ts"]);
        expect(files.map((f) => f.path)).toEqual(["src/z.ts", "a.ts", "src/a.ts"]);
    });

    it.each([
        ["names", [".env", "1.ts", "A.ts", "_z.ts", "a10.ts", "a2.ts", "src/a-b.ts", "src/a_b.ts"]],
        ["a folder that replaced a file", ["alpha.ts", "link", "m/x.ts", "zed.ts", "link/a.ts"]],
    ])("matches the sidebar for %s", async (_, paths) => {
        const files = paths.map(file);
        expect(sortFilesForTree(files).map((f) => f.path)).toEqual(await sidebarOrder(files));
    });

    it("keeps both entries when a file changes type", () => {
        const files = [file("b"), file("a"), file("a")];
        expect(sortFilesForTree(files)).toEqual([files[1]!, files[2]!, files[0]!]);
    });
});
