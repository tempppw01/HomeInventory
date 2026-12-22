"use client";

import { useRef, useState } from "react";

type SearchHistoryEntry = { id: string; query: string };

export function useSearchHistory() {
  const [entries, setEntries] = useState<SearchHistoryEntry[]>([]);
  const [clearing, setClearing] = useState(false);
  const [clearFailed, setClearFailed] = useState(false);
  const generation = useRef(0);

  async function load() {
    if (clearing) return;
    const request = ++generation.current;
    setEntries([]);
    setClearFailed(false);
    try {
      const response = await fetch("/api/search-history", { cache: "no-store" });
      const rows = response.ok ? await response.json() : [];
      if (request === generation.current) setEntries(Array.isArray(rows) ? rows : []);
    } catch {
      if (request === generation.current) setEntries([]);
    }
  }

  async function clear() {
    ++generation.current;
    setClearing(true);
    setClearFailed(false);
    try {
      const response = await fetch("/api/search-history", { method: "DELETE" });
      if (!response.ok) throw new Error();
      setEntries([]);
    } catch {
      setClearFailed(true);
    } finally {
      setClearing(false);
    }
  }

  return { entries, load, clear, clearing, clearFailed };
}

export async function saveSearchHistory(query: string) {
  const term = query.trim();
  if (!term || term.length > 120) return;
  try {
    await fetch("/api/search-history", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: term }),
      keepalive: true,
    });
  } catch {
    // 历史保存失败不应阻止查看详情。
  }
}
