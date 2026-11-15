import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/** Tables created after the generated types file (offers, quantity_requests, bids, notifications, message_hidden). */
export type AddonTable = "offers" | "quantity_requests" | "bids" | "notifications" | "message_hidden";

/** Untyped access to the add-on tables; every other table keeps its generated types. */
export function addonTable(sb: SupabaseClient<Database>, table: AddonTable) {
  return (sb as unknown as SupabaseClient).from(table);
}

export interface MessageInsert {
  listing_id: string | null;
  sender_id: string | null;
  recipient_id: string;
  sender_name?: string;
  sender_phone?: string;
  sender_email?: string;
  content: string;
  is_read?: boolean;
}

const missingSenderName = (e: PostgrestError | null) =>
  !!e && (e.message?.includes("sender_name") || e.code === "42703" || e.code === "PGRST204");

/**
 * Insert a chat message. `sender_name` is newer than the generated types and may be missing
 * on older databases, so the insert is retried without it.
 * Pass `returnId` only for signed-in senders: reading the row back needs select rights on it.
 */
export async function insertMessage(
  sb: SupabaseClient<Database>,
  payload: MessageInsert,
  opts: { returnId?: boolean } = {},
): Promise<{ id: string | null; error: PostgrestError | null }> {
  const messages = () => (sb as unknown as SupabaseClient).from("messages");
  const run = async (row: Partial<MessageInsert>) => {
    if (!opts.returnId) {
      const { error } = await messages().insert(row);
      return { id: null, error };
    }
    const { data, error } = await messages().insert(row).select("id").maybeSingle<{ id: string }>();
    return { id: data?.id ?? null, error };
  };

  const first = await run(payload);
  if (!missingSenderName(first.error)) return first;
  const { sender_name: _dropped, ...rest } = payload;
  return run(rest);
}
