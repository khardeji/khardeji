import { describe, expect, it } from "vitest";
import { isInternalPath, safeRedirect } from "./navigation";

describe("post-login and notification redirects", () => {
  it("keeps same-site paths, including their query string", () => {
    expect(safeRedirect("/tableau-de-bord?tab=offers")).toBe("/tableau-de-bord?tab=offers");
    expect(safeRedirect("/annonces/abc#offre")).toBe("/annonces/abc#offre");
  });

  it("refuses external or protocol-relative destinations", () => {
    for (const bad of ["https://evil.example", "//evil.example", "/\\evil.example", "javascript:alert(1)", "", undefined, 42]) {
      expect(isInternalPath(bad)).toBe(false);
      expect(safeRedirect(bad)).toBe("/");
    }
  });

  it("uses the given fallback", () => {
    expect(safeRedirect(null, "/annonces")).toBe("/annonces");
  });
});
