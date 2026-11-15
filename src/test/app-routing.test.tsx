import { QueryClient } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, rootRouteId } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";

import { routeTree } from "@/routeTree.gen";

/** Router opened at `href`, like a page load or `navigate({ href })` with a stored link. */
const leafMatchAt = (href: string) => {
  const router = createRouter({
    routeTree,
    context: { queryClient: new QueryClient() },
    history: createMemoryHistory({ initialEntries: [href] }),
  });
  return { location: router.latestLocation, leaf: router.matchRoutes(router.latestLocation).at(-1) };
};

// Match routes without running loaders or rendering: loaders may need a server or
// network the test run lacks, and jsdom never loads the stylesheets React waits on.
describe("App routing", () => {
  it("matches a page for / instead of falling back to not found", () => {
    expect(leafMatchAt("/").leaf?.routeId).not.toBe(rootRouteId);
  });

  it("resolves a stored notification link with a query string to the dashboard tab", () => {
    const { location, leaf } = leafMatchAt("/tableau-de-bord?tab=offers");

    expect(location.pathname).toBe("/tableau-de-bord");
    expect(leaf?.routeId).toBe("/_authenticated/tableau-de-bord");
    expect(leaf?.search).toMatchObject({ tab: "offers" });
  });

  it("ignores an unknown dashboard tab instead of breaking the page", () => {
    const { leaf } = leafMatchAt("/tableau-de-bord?tab=nope");

    expect(leaf?.routeId).toBe("/_authenticated/tableau-de-bord");
    expect((leaf?.search as { tab?: string }).tab).toBeUndefined();
  });

  it("matches listing detail pages by id", () => {
    const { leaf } = leafMatchAt("/annonces/3f0c2c1e-0000-4000-8000-000000000000");

    expect(leaf?.routeId).toBe("/annonces/$id");
    expect(leaf?.params).toMatchObject({ id: "3f0c2c1e-0000-4000-8000-000000000000" });
  });
});
