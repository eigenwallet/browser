import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const indexPath = fileURLToPath(new URL("../index.html", import.meta.url));

describe("the pre-JavaScript startup shell", () => {
  it("shows progress before the application bundle runs", () => {
    const html = fs.readFileSync(indexPath, "utf8");
    const root = html.match(
      /<div id="root">([\s\S]*?)<\/div>\s*<script type="module"/,
    );

    expect(root?.[1]).toContain("Starting eigenwallet");
    expect(root?.[1]).toContain("first visit can take longer");
    expect(root?.[1]).toContain('role="status"');
    expect(root?.[1]).toContain("JavaScript is disabled.");
    expect(root?.[1]).toContain("Enable JavaScript");
  });
});
