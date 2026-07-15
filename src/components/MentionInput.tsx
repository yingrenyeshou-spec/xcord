"use client";

import { useEffect, useId, useRef, useState } from "react";

type Suggestion = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
};

type MentionInputProps = {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  multiline?: boolean;
  rows?: number;
  maxLength?: number;
  className?: string;
  autoFocus?: boolean;
  onSubmit?: () => void;
};

function detectMention(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|\s)@([a-zA-Z0-9_]{0,20})$/);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    query: match[1],
  };
}

export default function MentionInput({
  value,
  onChange,
  placeholder,
  multiline = false,
  rows = 3,
  maxLength,
  className,
  autoFocus,
  onSubmit,
}: MentionInputProps) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const activeMentionRef = useRef("");
  const listboxId = useId();
  const [query, setQuery] = useState<string | null>(null);
  const [mentionStart, setMentionStart] = useState(-1);
  const [results, setResults] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);

  const closeDropdown = () => {
    activeMentionRef.current = "";
    setQuery(null);
    setMentionStart(-1);
    setResults([]);
    setLoading(false);
  };

  const updateMention = (text: string, cursor: number) => {
    const mention = detectMention(text, cursor);
    if (!mention) {
      closeDropdown();
      return;
    }

    const mentionKey = `${mention.start}:${mention.query}`;
    if (activeMentionRef.current !== mentionKey) {
      activeMentionRef.current = mentionKey;
      setResults([]);
      setLoading(false);
      setHighlight(0);
    }

    setMentionStart(mention.start);
    setQuery(mention.query);
  };

  const handleChange = (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const text = event.target.value;
    onChange(text);
    updateMention(text, event.target.selectionStart ?? text.length);
  };

  const handleCursorChange = (event: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const target = event.currentTarget;
    updateMention(target.value, target.selectionStart ?? target.value.length);
  };

  useEffect(() => {
    if (!query) {
      setResults([]);
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        const response = await fetch(`/api/users/search?q=${encodeURIComponent(query)}`, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("ユーザー検索に失敗しました");
        const data = await response.json();
        setResults(Array.isArray(data) ? data.slice(0, 6) : []);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "AbortError")) {
          setResults([]);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 150);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const selectUser = (user: Suggestion) => {
    if (mentionStart < 0) return;

    const input = inputRef.current;
    const cursor = input?.selectionStart ?? value.length;
    const before = value.slice(0, mentionStart);
    const after = value.slice(cursor);
    const inserted = `@${user.username} `;
    onChange(`${before}${inserted}${after}`);
    closeDropdown();

    requestAnimationFrame(() => {
      const position = before.length + inserted.length;
      input?.focus();
      input?.setSelectionRange(position, position);
    });
  };

  const open = query !== null && query.length > 0 && (loading || results.length > 0);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (results.length) setHighlight((current) => (current + 1) % results.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (results.length) setHighlight((current) => (current - 1 + results.length) % results.length);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && results.length > 0) {
        event.preventDefault();
        selectUser(results[highlight]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeDropdown();
        return;
      }
    }

    if (!multiline && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      onSubmit?.();
      return;
    }

    if (multiline && (event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      onSubmit?.();
    }
  };

  useEffect(() => {
    const handleOutsideClick = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        closeDropdown();
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const sharedProps = {
    value,
    placeholder,
    maxLength,
    autoFocus,
    className: className || "input",
    onChange: handleChange,
    onClick: handleCursorChange,
    onKeyUp: handleCursorChange,
    onKeyDown: handleKeyDown,
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    "aria-controls": open ? listboxId : undefined,
    "aria-activedescendant": open && results[highlight] ? `${listboxId}-${results[highlight].id}` : undefined,
  };

  return (
    <div className="relative flex-1 min-w-0" ref={wrapperRef}>
      {multiline ? (
        <textarea ref={inputRef as React.RefObject<HTMLTextAreaElement>} rows={rows} {...sharedProps} />
      ) : (
        <input ref={inputRef as React.RefObject<HTMLInputElement>} type="text" {...sharedProps} />
      )}
      {open && (
        <div
          id={listboxId}
          role="listbox"
          className="absolute bottom-full mb-1 left-0 w-72 max-w-[90vw] bg-secondary border border-app rounded-lg shadow-xl overflow-hidden z-50"
        >
          {loading && results.length === 0 && (
            <div className="px-3 py-2 text-xs text-muted">検索中...</div>
          )}
          {results.map((user, index) => (
            <button
              id={`${listboxId}-${user.id}`}
              key={user.id}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectUser(user);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`w-full flex items-center gap-2 px-3 py-2 text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <div className="w-6 h-6 rounded-full accent-bg flex items-center justify-center text-white text-[10px] font-bold shrink-0 overflow-hidden">
                {user.avatarUrl ? (
                  <img src={user.avatarUrl} className="w-full h-full object-cover" alt="" />
                ) : (
                  user.displayName?.[0]
                )}
              </div>
              <div className="min-w-0">
                <div className="truncate font-medium leading-tight">{user.displayName}</div>
                <div className="truncate text-xs text-muted leading-tight">@{user.username}</div>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
