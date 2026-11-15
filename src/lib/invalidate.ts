import type { QueryClient } from "@tanstack/react-query";

/** After a listing is reposted, sold or its deals change: refresh every view that shows it. */
export function refreshListingViews(qc: QueryClient) {
  return Promise.all(
    [["me", "listings"], ["me", "overview"], ["me", "offers"], ["me", "qty_requests"], ["me", "purchases"], ["catalog"]].map((queryKey) =>
      qc.invalidateQueries({ queryKey }),
    ),
  );
}
