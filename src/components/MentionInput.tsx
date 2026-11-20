"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { CHAT_COMMANDS, type ChatCommandMeta } from "@/lib/chatCommands";
import UserBadge from "./UserBadge";

type Suggestion = {
  id: string;
  username: string;
  displayName: string;
  avatarUrl?: string | null;
  isVerified?: boolean | null;
  isAdmin?: boolean | null;
  /** Discord の @everyone / @here のような特殊メンション。
   *  実ユーザーが居るわけではないので、選択してもプロフィールなどは開かず、
   *  投稿にテキストとして挿入されるだけ。MentionText 側でチップ表示に切替わる。 */
  isSpecial?: boolean;
  description?: string;
};

type EmojiSuggestion = {
  id: string;
  name: string;
  imageUrl: string;
  server?: { name: string } | null;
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
  /** 入力が空の状態で ↑ キーを押したとき（直前の自分のメッセージ編集用）。 */ 
  onArrowUp?: () => void;
  allowSpecialMentions?: boolean;
  mobileEnterCreatesNewLine?: boolean;
  /** Discord風: multilineでもEnterで送信し、Shift+Enterで改行する。 */
  submitOnEnter?: boolean;
  onBlur?: React.FocusEventHandler<HTMLTextAreaElement | HTMLInputElement>;
  onFocus?: React.FocusEventHandler<HTMLTextAreaElement | HTMLInputElement>;
};

const emojiFetcher = (url: string) => fetch(url).then((r) => r.json());

// 候補一覧のだいたいの最大高さ(上下どちらに開くか判定するための見積もり値)
// CSS 側の --suggest-max-height と揃えておく。
const DROPDOWN_HEIGHT_ESTIMATE = 320;

// @everyone / @here はどのサーバーでも意味は同じなので、静的な候補として
// 常に候補の先頭に並べておく。クリックで実ユーザー検索に行くことはなく、
// 投稿欄には "@everyone " のテキストとしてそのまま挿入される。
const SPECIAL_SUGGESTIONS: Suggestion[] = [
  {
    id: "_everyone",
    username: "everyone",
    displayName: "everyone",
    isSpecial: true,
    description: "チャンネルに参加している全員に通知",
  },
  {
    id: "_here",
    username: "here",
    displayName: "here",
    isSpecial: true,
    description: "オンラインの参加者に通知",
  },
];

function detectMention(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|\s)@([a-zA-Z0-9_]{0,20})$/);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    query: match[1],
  };
}

// :name のように入力し始めた時点(0文字でも)でカスタム絵文字の候補を出すためのトリガー検出。
// 既存の @メンション と同じ「直前が空白か行頭」というルールに合わせている。
function detectEmojiTrigger(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|\s):([a-zA-Z0-9_]{0,20})$/);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    query: match[1],
  };
}

// "/" ショートカットコマンド(Discordの/shrugなどを参考)のトリガー検出。
// メッセージの一番先頭で "/" を打ち始めた場合のみ候補を出す(Discordの挙動に合わせる)。
// スペースが入る = コマンド部分の入力が終わって引数を書き始めた合図なので、その時点で候補は閉じる。
function detectCommandTrigger(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/^\/([a-zA-Z0-9]{0,20})$/);
  if (!match) return null;

  return {
    start: 0,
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
  onArrowUp,
  allowSpecialMentions = false,
  mobileEnterCreatesNewLine = false,
  submitOnEnter = false,
  onBlur,
  onFocus,
}: MentionInputProps) {
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const activeMentionRef = useRef("");
  const listboxId = useId();

  // "mention" = @ユーザー検索, "emoji" = :カスタム絵文字, "command" = /ショートカットコマンド
  const [mode, setMode] = useState<"mention" | "emoji" | "command" | null>(null);
  const [query, setQuery] = useState<string | null>(null);
  const [triggerStart, setTriggerStart] = useState(-1);
  const [results, setResults] = useState<Suggestion[]>([]);
  const [loading, setLoading] = useState(false);
  const [highlight, setHighlight] = useState(0);
  // 候補一覧を入力欄の上/下どちらに開くか。デフォルトは上(SNS投稿欄など多くの場面で自然)だが、
  // 投稿欄が画面上部にあるなど上に十分な余白が無い場合は下に開く。
  const [dropUp, setDropUp] = useState(true);
  const [isMobileInput, setIsMobileInput] = useState(false);

  // 自分が参加している全サーバーのカスタム絵文字。メッセージ入力のたびに取り直す必要はないのでSWRでキャッシュ共有。
  const { data: allEmojis } = useSWR<EmojiSuggestion[]>("/api/emojis", emojiFetcher);

  const closeDropdown = () => {
    activeMentionRef.current = "";
    setMode(null);
    setQuery(null);
    setTriggerStart(-1);
    setResults([]);
    setLoading(false);
  };

  const updateSuggestions = (text: string, cursor: number) => {
    const mention = detectMention(text, cursor);
    if (mention) {
      const mentionKey = `mention:${mention.start}:${mention.query}`;
      if (activeMentionRef.current !== mentionKey) {
        activeMentionRef.current = mentionKey;
        setResults([]);
        setLoading(false);
        setHighlight(0);
      }
      setMode("mention");
      setTriggerStart(mention.start);
      setQuery(mention.query);
      return;
    }

    const emoji = detectEmojiTrigger(text, cursor);
    if (emoji) {
      const emojiKey = `emoji:${emoji.start}:${emoji.query}`;
      if (activeMentionRef.current !== emojiKey) {
        activeMentionRef.current = emojiKey;
        setHighlight(0);
      }
      setMode("emoji");
      setTriggerStart(emoji.start);
      setQuery(emoji.query);
      return;
    }

    const command = detectCommandTrigger(text, cursor);
    if (command) {
      const commandKey = `command:${command.query}`;
      if (activeMentionRef.current !== commandKey) {
        activeMentionRef.current = commandKey;
        setHighlight(0);
      }
      setMode("command");
      setTriggerStart(command.start);
      setQuery(command.query);
      return;
    }

    closeDropdown();
  };

  const handleChange = (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const text = event.target.value;
    onChange(text);
    updateSuggestions(text, event.target.selectionStart ?? text.length);
  };

  const handleCursorChange = (event: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const target = event.currentTarget;
    updateSuggestions(target.value, target.selectionStart ?? target.value.length);
  };


  useEffect(() => {
    if (!mobileEnterCreatesNewLine) {
      setIsMobileInput(false);
      return;
    }

    const query = window.matchMedia("(max-width: 767px), (pointer: coarse)");
    const update = () => setIsMobileInput(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [mobileEnterCreatesNewLine]);

  // @メンション: サーバー検索(デバウンス付き)
  useEffect(() => {
    if (mode !== "mention" || !query) {
      if (mode !== "mention") setResults([]);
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
        // 念のため: 検索 API が @everyone / @here を実ユーザーとして返してきた場合でも、
        // サーバー側でプロフィールを開こうとしてエラーになるのを防ぐため、ここで除外する。
        const lower = (s: string) => s.toLowerCase();
        const safe = allowSpecialMentions
          ? (Array.isArray(data) ? data : []).filter(
              (u: any) => !["everyone", "here"].includes(lower(u?.username))
            )
          : (Array.isArray(data) ? data : []);
        setResults(safe.slice(0, 6));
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
  }, [mode, query]);

  // :絵文字 候補: 既に取得済みのサーバー絵文字一覧をクライアント側で前方一致フィルタするだけなので即時表示できる
  const emojiResults = useMemo(() => {
    if (mode !== "emoji" || query === null || !allEmojis?.length) return [];
    const q = query.toLowerCase();
    return allEmojis.filter((e) => e.name.toLowerCase().startsWith(q)).slice(0, 8);
  }, [mode, query, allEmojis]);

  // @everyone / @here のように「実ユーザーが居ない特殊メンション」は、ユーザーが
  // @ を打った瞬間に候補の先頭に並べておく。query が空のうちも両方表示する。
  // ユーザーが更に文字を入力した場合(username.startsWith)で前方一致に絞り込む。
  const specialResults = useMemo<Suggestion[]>(() => {
    if (!allowSpecialMentions || mode !== "mention" || query === null) return [];
    const q = query.toLowerCase();
    return SPECIAL_SUGGESTIONS.filter((s) => s.username.startsWith(q));
  }, [allowSpecialMentions, mode, query]);

  // /コマンド 候補: ローカルの一覧を前方一致フィルタするだけ
  const commandResults = useMemo(() => {
    if (mode !== "command" || query === null) return [];
    const q = query.toLowerCase();
    return CHAT_COMMANDS.filter((c) => c.command.slice(1).toLowerCase().startsWith(q)).slice(0, 7);
  }, [mode, query]);

  // クリックされた候補に合わせて、本文中のトリガーを置換する共通処理。
  // 特殊メンションはユーザープロフィールを持たないのでinsertUserと同じく
  // テキスト挿入で完結する(selectUserProfile のような分岐を増やさないことで、
  // 将来の実装時にエラーの起きやすい分岐を持越しにくい設計にしている)。
  const replaceTriggerWithText = (inserted: string) => {
    if (triggerStart < 0) return;
    const input = inputRef.current;
    const cursor = input?.selectionStart ?? value.length;
    const before = value.slice(0, triggerStart);
    const after = value.slice(cursor);
    onChange(`${before}${inserted}${after}`);
    closeDropdown();
    requestAnimationFrame(() => {
      const position = before.length + inserted.length;
      input?.focus();
      input?.setSelectionRange(position, position);
    });
  };

  const selectUser = (user: Suggestion) => {
    // 実ユーザー / 特殊メンションどちらも "@username " のテキスト挿入で完了する。
    // 特殊メンションは MentionText 側で mention-special-chip(リンク無し)として描画されるので、
    // 誤ってプロフィールページを開こうとしてエラーになる事故が起きない。
    replaceTriggerWithText(`@${user.username} `);
  };

  const selectEmoji = (emoji: EmojiSuggestion) => {
    replaceTriggerWithText(`:${emoji.name}: `);
  };

  const selectCommand = (cmd: ChatCommandMeta) => {
    replaceTriggerWithText(`${cmd.command} `);
  };

  // 候補リスト全体を構築(特殊メンション → 実ユーザー の順)。
  // これを使って open 判定も行うので、特殊メンションのみが候補でも
  // ドロップダウンは表示される(ユーザーが @ を打った瞬間に候補を出したい)。
  const mergedMentions = useMemo(() => [...specialResults, ...results], [specialResults, results]);

  const mentionOpen = mode === "mention" && query !== null && (loading || mergedMentions.length > 0);
  const emojiOpen = mode === "emoji" && query !== null && emojiResults.length > 0;
  const commandOpen = mode === "command" && query !== null && commandResults.length > 0;
  const open = mentionOpen || emojiOpen || commandOpen;
  const activeCount = mentionOpen ? mergedMentions.length : emojiOpen ? emojiResults.length : commandResults.length;

  // グローバル index でハイライトを制御するための先頭オフセット
  const mentionSpecialCount = mentionOpen ? specialResults.length : 0;
  const mentionUserOffset = mentionSpecialCount;

  // 候補一覧を入力欄の上/下どちらに開くか判定する。
  // ツイート投稿欄のように画面上部にあり上の余白が足りない場合は下に開く。
  useEffect(() => {
    if (!open) return;
    const measure = () => {
      const el = wrapperRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const spaceAbove = rect.top;
      const spaceBelow = window.innerHeight - rect.bottom;
      setDropUp(spaceAbove >= DROPDOWN_HEIGHT_ESTIMATE || spaceAbove >= spaceBelow);
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (activeCount) setHighlight((current) => (current + 1) % activeCount);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (activeCount) setHighlight((current) => (current - 1 + activeCount) % activeCount);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && activeCount > 0) {
        event.preventDefault();
        if (mentionOpen) {
          const target = mergedMentions[highlight];
          if (target) selectUser(target);
        }
        else if (emojiOpen) selectEmoji(emojiResults[highlight]);
        else selectCommand(commandResults[highlight]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeDropdown();
        return;
      }
    }

    // ↑キー: 入力が空なら直前の自分のメッセージ編集へ（Discordと同じ）。
    // サジェスト表示中は ↑ が候補移動に使われるため、ここには来ない。
    if (event.key === "ArrowUp" && onArrowUp && value.trim() === "") {
      event.preventDefault();
      onArrowUp();
      return;
    }

    if ((submitOnEnter || !multiline) && event.key === "Enter" && !event.shiftKey) {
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
    onBlur,
    onFocus,
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    "aria-controls": open ? listboxId : undefined,
    "aria-activedescendant":
      open
        ? mentionOpen
          ? (mergedMentions[highlight] ? `${listboxId}-${mergedMentions[highlight].id}` : undefined)
          : emojiOpen
          ? (emojiResults[highlight] ? `${listboxId}-${emojiResults[highlight].id}` : undefined)
          : (commandResults[highlight] ? `${listboxId}-${commandResults[highlight].command}` : undefined)
        : undefined,
  };

  const dropdownPositionClass = dropUp ? "bottom-full mb-1" : "top-full mt-1";
  const renderTextarea = multiline || isMobileInput;

  return (
    <div className="relative flex-1 min-w-0" ref={wrapperRef}>
      {renderTextarea ? (
        <textarea ref={inputRef as React.RefObject<HTMLTextAreaElement>} rows={multiline ? rows : 1} {...sharedProps} />
      ) : (
        <input ref={inputRef as React.RefObject<HTMLInputElement>} type="text" {...sharedProps} />
      )}
      {mentionOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-80 max-w-[92vw] dropdown-menu z-50`}
        >
          {/* 特殊メンション(@everyone / @here)を上に固定表示。
              ここにある項目はサーバ上に実ユーザーが居るわけではないので、
              クリックしてもプロフィール遷移は発生せず、テキスト挿入のみ。
              MentionText 側で mention-special-chip(非リンク)として描画される。 */}
          {specialResults.map((user, index) => (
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
              className={`suggest-row w-full text-left text-sm transition-colors border-b border-app/60 ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <span
                aria-hidden
                className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 bg-tertiary"
                title="特殊メンション"
              >
                📣
              </span>
              <div className="min-w-0 flex-1">
                <div className="suggest-primary font-medium">@{user.displayName}</div>
                {user.description && (
                  <div className="suggest-secondary">{user.description}</div>
                )}
              </div>
            </button>
          ))}
          {loading && results.length === 0 && specialResults.length === 0 && (
            <div className="suggest-row text-xs text-muted">検索中...</div>
          )}
          {results.map((user, offset) => {
            const index = mentionUserOffset + offset;
            return (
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
                className={`suggest-row w-full text-left text-sm transition-colors ${
                  index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
                }`}
              >
                <div className="w-6 h-6 rounded-full accent-bg flex items-center justify-center text-white text-[10px] font-bold shrink-0 overflow-hidden">
                  {user.avatarUrl ? (
                    <img loading="lazy" src={user.avatarUrl} className="w-full h-full object-cover" alt="" />
                  ) : (
                    user.displayName?.[0]
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="suggest-primary font-medium inline-flex items-center gap-1">
                    {user.displayName}
                    {(user.isVerified || user.isAdmin) && (
                      <UserBadge isVerified={user.isVerified} isAdmin={user.isAdmin} size={12} />
                    )}
                  </div>
                  <div className="suggest-secondary">@{user.username}</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
      {emojiOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-64 max-w-[90vw] dropdown-menu z-50`}
        >
          {emojiResults.map((emoji, index) => (
            <button
              id={`${listboxId}-${emoji.id}`}
              key={emoji.id}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectEmoji(emoji);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`suggest-row w-full text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <img loading="lazy" src={emoji.imageUrl} className="w-6 h-6 object-contain shrink-0" alt={emoji.name} />
              <div className="min-w-0 flex-1">
                <div className="suggest-primary font-medium">:{emoji.name}:</div>
                {emoji.server?.name && (
                  <div className="suggest-secondary">{emoji.server.name}</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
      {commandOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-80 max-w-[92vw] dropdown-menu z-50`}
        >
          {commandResults.map((cmd, index) => (
            <button
              id={`${listboxId}-${cmd.command}`}
              key={cmd.command}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectCommand(cmd);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`suggest-row w-full text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <span className="suggest-primary text-xs font-mono accent shrink-0 min-w-[6.5rem]">{cmd.usage}</span>
              <span className="suggest-secondary text-xs flex-1">{cmd.description}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
