import { expect, jest, test } from "bun:test";

import { FileTreePanelContent } from "@/components/FileTreeSidebar";
import { fireEvent, render, waitFor } from "@testing-library/react";

import type { FileStatus, ParsedFile } from "@/lib/types";

function file(path: string, status: FileStatus): ParsedFile {
    return { path, status, additions: 1, deletions: 0, rawPatch: "" };
}

async function findRow(container: HTMLElement, path: string): Promise<HTMLElement> {
    return waitFor(() => {
        const row = [...container.querySelectorAll("*")]
            .map((el) => el.shadowRoot?.querySelector<HTMLElement>(`[data-item-path="${path}"]`))
            .find(Boolean);
        if (!row) throw new Error(`no tree row for ${path}`);
        return row;
    });
}

const swapped = [file("link", "deleted"), file("link/a.ts", "untracked")];

test("a file replaced by a folder of the same name keeps both rows clickable", async () => {
    const onScrollTo = jest.fn();
    const { container } = render(
        <FileTreePanelContent files={swapped} activePath="link" onScrollTo={onScrollTo} />,
    );

    const deleted = await findRow(container, "link (file)");
    expect(deleted.dataset.itemGitStatus).toBe("deleted");
    fireEvent.click(deleted);
    expect(onScrollTo).toHaveBeenLastCalledWith("link");
    fireEvent.click(await findRow(container, "link/a.ts"));
    expect(onScrollTo).toHaveBeenLastCalledWith("link/a.ts");
    expect(onScrollTo).toHaveBeenCalledTimes(2);
});

test("a reload can replace a file with a folder of the same name", async () => {
    const props = { activePath: null, onScrollTo: () => {} };
    const { container, rerender } = render(
        <FileTreePanelContent files={[file("link", "modified")]} {...props} />,
    );
    await findRow(container, "link");
    rerender(<FileTreePanelContent files={swapped} {...props} />);
    await findRow(container, "link (file)");
    await findRow(container, "link/a.ts");
});
