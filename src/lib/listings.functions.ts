// Member actions on their own listings. Every call runs as the signed-in user (database rules apply).
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Json } from "@/integrations/supabase/types";
import { addonTable } from "./supabase-addons";
import { resolveListingImages, rowToListing, STORAGE_PREFIX } from "./catalog-map";
import { getEffectivePlan, listingProblems, PLAN_CONFIG, type ListingInput, type ListingProblem } from "./listing-rules";

export type CreateListingResult = { ok: true; id: string } | { ok: false; error: ListingProblem | "blocked" | "failed" };

export const createListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: ListingInput) => d)
  .handler(async ({ data, context }): Promise<CreateListingResult> => {
    const { supabase, userId } = context;
    const problems = listingProblems(data);
    if (problems.length) return { ok: false, error: problems[0]! };
    if (data.photos.some((p) => !p.startsWith(`${userId}/`))) return { ok: false, error: "photos" };

    const { data: profile } = await supabase
      .from("profiles")
      .select("full_name, phone, account_type, is_blocked, created_at, tokens_balance, subscription_plan, subscription_status, subscription_expires_at")
      .eq("id", userId)
      .maybeSingle();
    if (profile?.is_blocked) return { ok: false, error: "blocked" };

    const userPlan = (profile as any)?.subscription_plan || "basique";
    const expiresAt = (profile as any)?.subscription_expires_at;
    const effectivePlan = getEffectivePlan(userPlan, expiresAt);
    const planLimits = PLAN_CONFIG[effectivePlan];

    // Quota check: active and pending listings cannot exceed the user's plan limit
    const { count: activeCount } = await supabase
      .from("listings")
      .select("id", { count: "exact", head: true })
      .eq("owner_id", userId)
      .in("status", ["approved", "pending"]);

    if ((activeCount ?? 0) >= planLimits.maxListings) {
      return { ok: false, error: "plan_limit_reached" };
    }

    if (data.photos.length > planLimits.maxPhotos) {
      return { ok: false, error: "photos" };
    }

    let tokenCost = 0;
    if (data.urgent) tokenCost += 3;
    if (data.featured) tokenCost += 15;

    if (tokenCost > 0) {
      const balance = (profile as any)?.tokens_balance ?? 0;
      if (balance < tokenCost) {
        return { ok: false, error: "insufficient_tokens" };
      }
      await supabase
        .from("profiles")
        .update({ tokens_balance: balance - tokenCost } as any)
        .eq("id", userId);
    }

    const { data: cat } = await supabase.from("categories").select("subcategories").eq("slug", data.category).eq("is_active", true).maybeSingle();
    if (!cat || !cat.subcategories.includes(data.subcategory)) return { ok: false, error: "category" };

    const same = (s: string) => ({ ar: s.trim(), fr: s.trim(), en: s.trim() });
    const auction = data.saleType === "enchere";
    const { data: row, error } = await supabase
      .from("listings")
      .insert({
        owner_id: userId,
        title: same(data.title),
        description: same(data.description.slice(0, 4000)),
        category: data.category,
        subcategory: data.subcategory,
        governorate: data.governorate,
        city: same(data.city.slice(0, 80)),
        price: auction ? data.startPrice : data.price,
        unit: data.unit,
        stock: data.unit === "libre" ? 0 : data.stock,
        sale_type: data.saleType,
        images: data.photos.map((p) => STORAGE_PREFIX + p),
        urgent: Boolean(data.urgent),
        featured: Boolean(data.featured),
        seller: {
          name: profile?.full_name || "—",
          kind: profile?.account_type ?? "particulier",
          verified: false,
          memberSince: (profile?.created_at ?? new Date().toISOString()).slice(0, 4),
          phone: profile?.phone ?? "",
        },
        auction: auction
          ? ({
              startPrice: data.startPrice,
              increment: data.increment,
              startsAt: new Date(data.startAt).toISOString(),
              endsAt: new Date(data.endAt).toISOString(),
              bids: [],
            } as Json)
          : null,
        status: "pending",
      })
      .select("id")
      .single();
    if (error || !row) {
      console.error("listing insert failed", error?.message);
      return { ok: false, error: "failed" };
    }
    if (auction && data.reservePrice && data.reservePrice > 0) {
      await supabase.from("listing_private").insert({ listing_id: row.id, owner_id: userId, reserve_price: data.reservePrice });
    }
    return { ok: true, id: row.id };
  });

export const getMyListings = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabase, userId } = context;
    const { data, error } = await supabase
      .from("listings")
      .select("*")
      .eq("owner_id", userId)
      .or("moderation_note.is.null,moderation_note.not.in.(owner_deleted,reposted)")
      .order("created_at", { ascending: false });
    if (error) throw new Error("my_listings_unavailable");
    return resolveListingImages(supabase, data.map(rowToListing));
  });

export const deleteMyListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: row } = await supabase.from("listings").select("id").eq("id", data.id).eq("owner_id", userId).maybeSingle();
    if (!row) return { ok: false as const };
    // Keep the row so the account total stays the number of posts ever published.
    const { error } = await supabase
      .from("listings")
      .update({ status: "hidden", moderation_note: "owner_deleted" } as any)
      .eq("id", data.id)
      .eq("owner_id", userId);
    if (error) return { ok: false as const };
    return { ok: true as const };
  });

/** Mark a listing as sold so it immediately disappears from public view. */
export const markListingSold = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string }) => d)
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: row, error: fetchErr } = await supabase
      .from("listings")
      .select("id, owner_id, seller")
      .eq("id", data.id)
      .maybeSingle();

    if (fetchErr || !row) return { ok: false, error: "not_found" } as const;
    if (row.owner_id !== userId) return { ok: false, error: "not_owner" } as const;

    const seller = row.seller && typeof row.seller === "object" && !Array.isArray(row.seller) ? { ...(row.seller as object) } : {};
    delete (seller as { activeBoost?: unknown }).activeBoost;

    const { data: updated, error } = await supabase
      .from("listings")
      .update({ status: "sold", urgent: false, featured: false, seller } as any)
      .eq("id", data.id)
      .eq("owner_id", userId)
      .select("id, status")
      .maybeSingle();

    if (error || !updated || updated.status !== "sold") {
      console.error("markListingSold failed", error?.message ?? "no row updated");
      return { ok: false, error: "failed" } as const;
    }
    return { ok: true } as const;
  });

/** Change the quantity still for sale. Zero stock marks the listing sold so it leaves the catalog. */
export const setMyListingStock = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; stock: number }) => ({
    id: String(d.id),
    stock: Math.max(0, Number(d.stock) || 0),
  }))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: row, error: fetchErr } = await supabase
      .from("listings")
      .select("id, owner_id, unit, status, seller")
      .eq("id", data.id)
      .maybeSingle();

    if (fetchErr || !row) return { ok: false as const, error: "not_found" };
    if (row.owner_id !== userId) return { ok: false as const, error: "not_owner" };

    const stock = row.unit === "libre" ? 0 : data.stock;
    const status = row.unit !== "libre" && stock <= 0 ? "sold" : row.status === "sold" && stock > 0 ? "approved" : row.status;
    const seller = row.seller && typeof row.seller === "object" && !Array.isArray(row.seller) ? { ...(row.seller as object) } : {};
    if (status === "sold") delete (seller as { activeBoost?: unknown }).activeBoost;

    const { error } = await supabase
      .from("listings")
      .update({ stock, status, ...(status === "sold" ? { urgent: false, featured: false, seller } : {}) } as any)
      .eq("id", data.id)
      .eq("owner_id", userId);

    if (error) return { ok: false as const, error: "failed" };
    return { ok: true as const, stock, status };
  });

/**
 * Republish a listing as a brand-new post on the owner's account.
 * The original is removed from the owner's list and cannot be reposted again.
 */
export const repostMyListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: { id: string; stock?: number | undefined }) => ({
    id: String(d.id),
    stock: d.stock == null ? undefined : Number(d.stock),
  }))
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: row, error: fetchErr } = await supabase
      .from("listings")
      .select("*")
      .eq("id", data.id)
      .eq("owner_id", userId)
      .maybeSingle();

    if (fetchErr || !row) return { ok: false as const, error: "not_found" };
    if (row.moderation_note === "reposted") return { ok: false as const, error: "already" };

    const stock =
      row.unit === "libre"
        ? 0
        : data.stock != null && data.stock > 0
          ? data.stock
          : Number(row.stock) > 0
            ? Number(row.stock)
            : 0;

    if (row.unit !== "libre" && !(stock > 0)) {
      return { ok: false as const, error: "stock" };
    }

    const { data: created, error } = await supabase
      .from("listings")
      .insert({
        owner_id: userId,
        title: row.title,
        description: row.description,
        category: row.category,
        subcategory: row.subcategory,
        governorate: row.governorate,
        city: row.city,
        price: row.price,
        unit: row.unit,
        stock,
        sale_type: row.sale_type,
        images: row.images,
        seller: row.seller,
        auction: row.auction,
        urgent: false,
        featured: false,
        status: "pending",
        moderation_note: "Republication — nouvelle annonce en attente de validation",
      })
      .select("id")
      .single();

    if (error || !created) {
      console.error("repostMyListing failed", error?.message);
      return { ok: false as const, error: "failed" };
    }

    // Keep accepted offers and quantity deals on the new post.
    // They reference the listing, and deleting the sold original would otherwise remove them.
    await addonTable(supabase, "offers").update({ listing_id: created.id }).eq("listing_id", data.id).eq("seller_id", userId);
    await addonTable(supabase, "quantity_requests").update({ listing_id: created.id }).eq("listing_id", data.id).eq("seller_id", userId);
    await supabase.from("messages").update({ listing_id: created.id }).eq("listing_id", data.id).or(`sender_id.eq.${userId},recipient_id.eq.${userId}`);
    await supabase.from("listing_private").update({ listing_id: created.id }).eq("listing_id", data.id).eq("owner_id", userId);
    await supabase.from("favorites").update({ listing_id: created.id }).eq("listing_id", data.id);

    const seller = row.seller && typeof row.seller === "object" && !Array.isArray(row.seller) ? { ...(row.seller as object) } : {};
    delete (seller as { activeBoost?: unknown }).activeBoost;
    const { error: hideErr } = await supabase
      .from("listings")
      .update({ status: "hidden", urgent: false, featured: false, seller, moderation_note: "reposted" } as any)
      .eq("id", data.id)
      .eq("owner_id", userId);
    if (hideErr) {
      console.error("repostMyListing hide original failed", hideErr.message);
      return { ok: false as const, error: "failed" };
    }

    return { ok: true as const, id: created.id };
  });

/**
 * Update listing details.
 * Setting status to 'pending' ensures the modified listing undergoes
 * admin re-moderation before going live again.
 */
export const updateMyListing = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    (d: {
      id: string;
      title: string;
      description: string;
      category: string;
      subcategory: string;
      governorate: string;
      city: string;
      price: number;
      unit: string;
      stock: number;
    }) => d
  )
  .handler(async ({ data, context }) => {
    const { supabase, userId } = context;
    const { data: row, error: fetchErr } = await supabase
      .from("listings")
      .select("id, owner_id")
      .eq("id", data.id)
      .maybeSingle();

    if (fetchErr || !row) return { ok: false, error: "not_found" } as const;
    if (row.owner_id !== userId) return { ok: false, error: "not_owner" } as const;

    const same = (s: string) => ({ ar: s.trim(), fr: s.trim(), en: s.trim() });

    const { error } = await supabase
      .from("listings")
      .update({
        title: same(data.title),
        description: same(data.description.slice(0, 4000)),
        category: data.category,
        subcategory: data.subcategory,
        governorate: data.governorate,
        city: same(data.city.slice(0, 80)),
        price: data.price,
        unit: data.unit as any,
        stock: data.unit === "libre" ? 0 : data.stock,
        status: "pending", // Re-moderation required by admin
        moderation_note: "Modification soumise par le vendeur — en attente de validation admin",
      } as any)
      .eq("id", data.id)
      .eq("owner_id", userId);

    if (error) {
      console.error("updateMyListing failed", error.message);
      return { ok: false, error: "failed" } as const;
    }
    return { ok: true } as const;
  });
