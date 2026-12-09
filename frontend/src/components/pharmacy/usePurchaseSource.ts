"use client";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { apiClient } from "@/lib/api";
import { getErrorMessage } from "@/lib/utils";
import type { PurchaseSourceMap } from "@/lib/purchase-invoice-source";

export type SourcePageImage =
  | { status: "loading" }
  | { status: "ready"; url: string }
  | { status: "error"; message: string };
export type PurchaseSourceState = {
  map: PurchaseSourceMap | null;
  pageCount: number;
  loading: boolean;
  error: string;
  locating: boolean;
  locateFailed: boolean;
  pages: Readonly<Record<number, SourcePageImage>>;
  focusSeq: number;
};
const initial: PurchaseSourceState = {
  map: null,
  pageCount: 1,
  loading: true,
  error: "",
  locating: false,
  locateFailed: false,
  pages: {},
  focusSeq: 0,
};
const idle: PurchaseSourceState = { ...initial, loading: false };

type Entry = {
  documentId: string;
  state: PurchaseSourceState;
  listeners: Set<() => void>;
  users: number;
  closed: boolean;
  locating: boolean;
  requests: AbortController;
};
const entries = new Map<string, Entry>();
const update = (entry: Entry, change: Partial<PurchaseSourceState>) => {
  entry.state = { ...entry.state, ...change };
  entry.listeners.forEach((listener) => listener());
};
const setPage = (entry: Entry, page: number, image: SourcePageImage) =>
  update(entry, { pages: { ...entry.state.pages, [page]: image } });

function loadMap(entry: Entry) {
  update(entry, { loading: true, error: "" });
  apiClient
    .get<{ sourceMap: PurchaseSourceMap | null; pageCount?: number }>(
      `/pharmacy/purchase-invoices/documents/${entry.documentId}/source-map`,
    )
    .then((result) => {
      if (entry.closed) return;
      update(entry, {
        map: result?.sourceMap?.version === 1 ? result.sourceMap : null,
        pageCount: Math.min(
          50,
          Math.max(
            1,
            result?.pageCount || result?.sourceMap?.pages.length || 1,
          ),
        ),
      });
    })
    .catch((err) => {
      if (!entry.closed) update(entry, { error: getErrorMessage(err) });
    })
    .finally(() => {
      if (!entry.closed) update(entry, { loading: false });
    });
}

function loadPage(entry: Entry, page: number) {
  const known = entry.state.pages[page];
  if (known && known.status !== "error") return;
  setPage(entry, page, { status: "loading" });
  fetch(
    `/api/pharmacy/purchase-invoices/documents/${entry.documentId}/pages/${page}`,
    { credentials: "include", signal: entry.requests.signal },
  )
    .then(async (response) => {
      if (!response.ok)
        throw new Error(
          "Could not load this invoice page. Retry or download the original.",
        );
      const url = URL.createObjectURL(await response.blob());
      if (entry.closed) URL.revokeObjectURL(url);
      else setPage(entry, page, { status: "ready", url });
    })
    .catch((err) => {
      if (!entry.closed)
        setPage(entry, page, { status: "error", message: getErrorMessage(err) });
    });
}

async function locate(entry: Entry) {
  if (entry.locating) return;
  entry.locating = true;
  update(entry, { locating: true, error: "", locateFailed: false });
  try {
    const result = await apiClient.post<PurchaseSourceMap>(
      `/pharmacy/purchase-invoices/documents/${entry.documentId}/source-map`,
      {},
    );
    if (!entry.closed) update(entry, { map: result });
  } catch (err) {
    if (!entry.closed)
      update(entry, { error: getErrorMessage(err), locateFailed: true });
  } finally {
    entry.locating = false;
    if (!entry.closed) update(entry, { locating: false });
  }
}

function requestFocus(entry: Entry) {
  update(entry, { focusSeq: entry.state.focusSeq + 1 });
}

function retry(entry: Entry) {
  loadMap(entry);
  Object.entries(entry.state.pages).forEach(([page, image]) => {
    if (image.status === "error") loadPage(entry, Number(page));
  });
}

function acquire(documentId: string, listener: () => void) {
  let entry = entries.get(documentId);
  if (!entry) {
    entry = {
      documentId,
      state: initial,
      listeners: new Set(),
      users: 0,
      closed: false,
      locating: false,
      requests: new AbortController(),
    };
    entries.set(documentId, entry);
    loadMap(entry);
  }
  entry.users += 1;
  entry.listeners.add(listener);
  return entry;
}

function release(entry: Entry, listener: () => void) {
  entry.listeners.delete(listener);
  entry.users -= 1;
  if (entry.users > 0) return;
  entry.closed = true;
  entry.requests.abort();
  Object.values(entry.state.pages).forEach((image) => {
    if (image.status === "ready") URL.revokeObjectURL(image.url);
  });
  if (entries.get(entry.documentId) === entry) entries.delete(entry.documentId);
}

/**
 * @cc [owner:nareshshah139,label:state] purchase-source-focus-request
 * Each `requestFocus()` MUST raise `focusSeq` by one for every caller of the same document, so a caller can tell a new
 * request to show the selected field from an earlier one even when the selection is unchanged. It MUST NOT load a
 * page or change the map, the pages or the selection.
 */
/**
 * @cc [owner:nareshshah139,label:state] purchase-source-loaded-once
 * While any caller for a document is mounted, its source map and each of its page images MUST be requested once,
 * whatever the number of callers, until a caller retries a failed one. When the last caller unmounts, page requests
 * in flight MUST be aborted, their late results dropped, and every image URL created revoked.
 */
export function usePurchaseSource(documentId: string | undefined) {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!documentId) return () => {};
      const entry = acquire(documentId, listener);
      return () => release(entry, listener);
    },
    [documentId],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => (documentId ? (entries.get(documentId)?.state ?? initial) : idle),
    () => (documentId ? initial : idle),
  );
  const actions = useMemo(() => {
    const entry = () => (documentId ? entries.get(documentId) : undefined);
    return {
      loadPage: (page: number) => {
        const current = entry();
        if (current) loadPage(current, page);
      },
      locate: () => {
        const current = entry();
        if (current) void locate(current);
      },
      requestFocus: () => {
        const current = entry();
        if (current) requestFocus(current);
      },
      retry: () => {
        const current = entry();
        if (current) retry(current);
      },
    };
  }, [documentId]);
  return { ...state, ...actions };
}
