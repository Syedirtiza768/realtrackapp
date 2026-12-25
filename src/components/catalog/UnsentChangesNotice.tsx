import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Send } from "lucide-react";
import { fetchWithAuth } from "../../lib/authApi";

interface UnsentChange {
  storeId: string;
  storeName: string;
  itemId: string;
  title?: { saved: string; onEbay: string };
  price?: { saved: number; onEbay: number };
}

interface Props {
  listingId: string;
  canPublish: boolean;
  onPublish: (storeIds: string[]) => void;
}

/** Says when a saved edit has not reached eBay yet: saving alone sends nothing. */
export default function UnsentChangesNotice({
  listingId,
  canPublish,
  onPublish,
}: Props) {
  const { data } = useQuery({
    queryKey: ["unsent-changes", listingId],
    queryFn: () =>
      fetchWithAuth<{ changes: UnsentChange[] }>(
        `/api/listings/${listingId}/unsent-changes`,
      ),
  });
  const changes = data?.changes ?? [];
  if (!changes.length) return null;

  const storeIds = [...new Set(changes.map((c) => c.storeId))];
  return (
    <div
      role="status"
      className="rounded-lg border border-amber-300 dark:border-amber-800/60 bg-amber-50 dark:bg-amber-950/30 p-3 flex items-start gap-3"
    >
      <AlertTriangle size={16} className="text-amber-500 shrink-0 mt-0.5" />
      <div className="flex-1 min-w-0 text-amber-800 dark:text-amber-200">
        <p className="text-sm font-medium">Saved, but not on eBay yet</p>
        <ul className="mt-1 max-h-32 overflow-y-auto text-xs space-y-0.5">
          {changes.map((c) => (
            <li key={c.itemId}>
              {c.storeName} ({c.itemId}):{" "}
              {[
                c.title && `eBay still shows the title “${c.title.onEbay}”`,
                c.price &&
                  `eBay price ${c.price.onEbay.toFixed(2)}, saved ${c.price.saved.toFixed(2)}`,
              ]
                .filter(Boolean)
                .join("; ")}
            </li>
          ))}
        </ul>
      </div>
      {canPublish && (
        <button
          type="button"
          onClick={() => onPublish(storeIds)}
          className="shrink-0 flex items-center gap-1.5 px-3 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-medium"
        >
          <Send size={14} />
          Publish changes…
        </button>
      )}
    </div>
  );
}
