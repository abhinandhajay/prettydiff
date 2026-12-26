import { describe, expect, test } from "bun:test";

import { EmptyState } from "@/components/EmptyState";
import { render, screen } from "@testing-library/react";

describe("EmptyState", () => {
    test("loading strips the trailing ellipsis and animates it instead", () => {
        render(<EmptyState kind="loading" title="Preparing diff…" />);
        expect(screen.queryByText("Preparing diff…")).not.toBeInTheDocument();
        expect(screen.getByText(/Preparing diff/)).toBeInTheDocument();
        expect(screen.getByText("…")).toBeInTheDocument();
    });

    test("non-loading kinds have no animated ellipsis", () => {
        render(<EmptyState kind="empty" title="No changes" />);
        expect(screen.queryByText("…")).not.toBeInTheDocument();
    });
});
