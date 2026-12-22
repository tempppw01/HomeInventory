"use client";

import { ChevronRight, Clock, Package, Search, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Item } from "@/types";
import { searchSuggestions } from "@/lib/item-search";
import { localDateOf } from "@/lib/local-date";
import { saveSearchHistory, useSearchHistory } from "./search-history";

export function SearchBox({ results, paths, value, onChange, onSelect }: {
  results: Item[];
  paths: ReadonlyMap<string, string>;
  value: string;
  onChange: (value: string) => void;
  onSelect: (item: Item) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const history = useSearchHistory();
  const term = value.trim();
  const suggestions = useMemo(() => open ? searchSuggestions(results, term) : [], [open, results, term]);
  const options = term ? suggestions : history.entries;
  const expanded = open && options.length > 0;
  const activeIndex = expanded ? options.findIndex((option) => option.id === activeId) : -1;
  const optionId = (index: number) => listId + "-" + index;
  const selectedId = activeIndex >= 0 ? optionId(activeIndex) : undefined;

  useEffect(() => {
    if (selectedId) document.getElementById(selectedId)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  function close() {
    setOpen(false);
    setActiveId(null);
  }

  function choose(option: typeof options[number]) {
    close();
    if ("query" in option) {
      onChange(option.query);
      input.current?.blur();
    } else {
      void saveSearchHistory(option.name);
      onSelect(option);
    }
  }

  return (
    <div className="relative z-20" onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) close();
    }} onKeyDown={(event) => {
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        close();
        input.current?.focus();
      }
    }}>
      <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 muted" size={18} />
      <input
        id="global-search"
        ref={input}
        value={value}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={expanded ? listId : undefined}
        aria-activedescendant={selectedId}
        aria-autocomplete="list"
        aria-label="搜索物品、编号、条码、分类或位置"
        enterKeyHint="search"
        placeholder="搜索物品、条码或位置"
        autoComplete="off"
        className="input search-input"
        onChange={(event) => {
          onChange(event.target.value);
          setActiveId(null);
          setOpen(Boolean(event.target.value.trim()));
        }}
        onFocus={() => {
          setOpen(true);
          if (!term) void history.load();
        }}
        onClick={() => {
          // 清空输入后焦点仍在框内，重新点击不会触发 focus。历史可能已在别处清空。
          if (!open && !term) void history.load();
          setOpen(true);
        }}
        onKeyDown={(event) => {
          // 输入法确认候选词时也会发 Enter，不能把它当成跳转或提交。
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const rows = term && !open ? searchSuggestions(results, term) : options;
            if (!rows.length) return;
            event.preventDefault();
            setOpen(true);
            const next = event.key === "ArrowDown" ? activeIndex + 1 : activeIndex < 0 ? rows.length - 1 : activeIndex - 1;
            setActiveId(rows[next]?.id ?? null);
          } else if (event.key === "Enter") {
            event.preventDefault();
            if (activeIndex >= 0) choose(options[activeIndex]);
            else if (term) {
              void saveSearchHistory(term);
              close();
              input.current?.blur();
            }
          }
        }}
      />
      {value && <button
        type="button"
        aria-label="清空搜索词"
        className="absolute right-0 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full muted hover:text-[var(--foreground)]"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          input.current?.focus();
          onChange("");
          close();
        }}
      ><X size={17} /></button>}
      {expanded && (
        <div className="absolute inset-x-0 top-full mt-2 max-h-[min(22rem,46dvh)] overflow-y-auto overscroll-contain rounded-[18px] border p-1.5 shadow-xl"
          style={{ background: "var(--surface-solid)", borderColor: "var(--hairline)" }}>
          {term ? (
            <div className="flex justify-between gap-2 px-3 py-2 text-xs muted">
              <span>匹配 {results.length} 件</span>
              <span>点选查看详情</span>
            </div>
          ) : (
            <div className="flex items-center justify-between px-3">
              <span className="text-xs font-bold muted">最近搜索</span>
              <button type="button" className="min-h-11 px-2 text-xs font-bold muted"
                disabled={history.clearing} onMouseDown={(event) => event.preventDefault()}
                onClick={() => { input.current?.focus(); void history.clear(); }}>
                {history.clearing ? "清空中…" : "清空"}
              </button>
              {history.clearFailed && <span className="text-xs" role="alert">清空失败，请重试</span>}
            </div>
          )}
          <div role="listbox" id={listId} aria-label={term ? "匹配的物品" : "最近搜索"}>
            {options.map((option, index) => (
              <div key={option.id} id={optionId(index)} role="option" aria-selected={activeIndex === index}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => choose(option)}
                className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl px-3 py-2.5 hover:bg-[var(--surface-soft)] aria-selected:bg-[var(--primary-soft)]">
                {"query" in option ? <>
                  <Clock size={15} className="shrink-0 muted" />
                  <span className="truncate text-sm">{option.query}</span>
                </> : <>
                  <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-cover bg-center"
                    style={option.imageUrl ? { backgroundImage: 'url(' + option.imageUrl + ')' } : { background: "var(--surface-soft)" }}>
                    {!option.imageUrl && <Package size={18} className="muted" />}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <strong className="truncate text-sm">{option.name}</strong>
                      <span className="shrink-0 text-xs font-bold tabular-nums text-[var(--primary-strong)]">
                        {option.quantity > 0 ? option.quantity + " " + option.unit : "已用完"}
                      </span>
                    </div>
                    <div className="mt-0.5 break-words text-xs muted">
                      {paths.get(option.locationId ?? "") ?? option.location?.name ?? "未设置位置"}
                    </div>
                    {(option.itemCode || option.expiryDate) && <div className="mt-0.5 truncate text-[11px] muted">
                      {[option.expiryDate && localDateOf(option.expiryDate) + " 到期", option.itemCode].filter(Boolean).join(" · ")}
                    </div>}
                  </div>
                  <ChevronRight size={15} className="shrink-0 muted" />
                </>}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
