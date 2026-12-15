"use client";

import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Hash } from "lucide-react";
import { CHAT_COMMANDS, type ChatCommandMeta } from "@/lib/chatCommands";
import { ALL_EMOJIS } from "./EmojiPicker";
import { topColorRole } from "@/lib/permissions";
import { getRecentHashtags, filterHashtagCandidates } from "@/lib/recentHashtags";
// 2026-12-13 連続スイープ 1941 #15: メンション補完の直前文字は抽出側
// (src/lib/mentions.ts) と共通の集合を使う (補完したのに通知されない穴)。
import { MENTION_BOUNDARY_SOURCE } from "@/lib/mentions";
// 2026-12-13 連続スイープ 1941 #32: 文字数クランプは書記素単位で切る。
import { sliceToMaxUnits } from "@/lib/grapheme";
import {isAllowedPostImageUrl, optimizedAvatarUrl, optimizedImageUrl} from "@/lib/imagekitUrl";
import UserBadge from "./UserBadge";

/** 親コンポーザーから呼ぶ imperative API（D1: カーソル位置への絵文字挿入用）。 */
export type MentionInputHandle = {
  /** value のカーソル位置にテキストを挿入し、入力欄へフォーカスを戻す。 */
  insertAtCursor: (text: string) => void;
  focus: () => void;
};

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
  /** サーバー内での表示色（最上位ロールの色）。 */
  color?: string | null;
};

type RoleSuggestion = {
  id: string;
  name: string;
  color?: string | null;
};

type ChannelSuggestion = {
  id: string;
  name: string;
  type?: string;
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
  /** ペースト／ドラッグ＆ドロップされたファイル（画像等）。渡すと入力欄が受け付ける。 */
  onFiles?: (files: File[]) => void;
  /** 同一サーバーのメンバー（user + roles 付き）。渡すと @ 候補がサーバー内に限定される。 */
  serverMembers?: any[];
  /** 同一サーバーのロール。渡すと @ 候補にロールが出る。 */
  serverRoles?: any[];
  /** 同一サーバーのチャンネル。渡すと # 補完が出る。 */
  channels?: any[];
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

// 2026-12-13 連続スイープ 1941 #15: 直前文字は抽出・表示と共通集合。
const DETECT_MENTION_RE = new RegExp(`(?:^|${MENTION_BOUNDARY_SOURCE})@([a-zA-Z0-9_]{0,24})$`);
function detectMention(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(DETECT_MENTION_RE);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    query: match[1],
  };
}

// :name のように入力し始めた時点(0文字でも)でカスタム絵文字の候補を出すためのトリガー検出。
// 2026-11-23 19:41 #16: 直前文字を @／# と同じ日本語句読点・括弧入りにする
// (従来は行頭か空白のみで、句読点の直後で開かなかった)。
function detectEmojiTrigger(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|[\s、。，．・（）「」『』【】〈〉《》［］｛｝]):([a-zA-Z0-9_]{0,20})$/);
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

// "#" チャンネル補完のトリガー検出。@ と同じく行頭／空白後のみ。
function detectChannelTrigger(text: string, cursor: number) {
  const before = text.slice(0, cursor);
  const match = before.match(/(?:^|[\s、。，．・（）「」『』【】〈〉《》［］｛｝])#([\p{L}\p{N}_-]{0,40})$/u);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    query: match[1],
  };
}

// 2026-12-07 日次 #7: "#" ハッシュタグ補完のトリガー検出。
// チャンネル補完と同じ位置・文字種で検出する (channels が渡されていない
// 入力欄で使う。渡されている場合はチャンネル補完が優先される)。
function detectHashtagTrigger(text: string, cursor: number) {
  return detectChannelTrigger(text, cursor);
}

const MentionInput = forwardRef<MentionInputHandle, MentionInputProps>(function MentionInput(
  {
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
    onFiles,
    serverMembers,
    serverRoles,
    channels,
  }: MentionInputProps,
  ref
) {
  // 2026-12-15 連続スイープ 0341 #20: 最近使ったハッシュタグは
  // アカウント別に引く (切替後に前アカウントのタグを出さない)。
  const { data: session } = useSession();
  const recentHashtagUserId: string | null = session?.user?.id ?? null;
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement>(null);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const activeMentionRef = useRef("");
  // 2026-12-14 連続スイープ 1941 #5: Escape で閉じたトリガー
  // ("mode:start") を記録し、keyup の再検出で即開き直さない。
  // 同じトリガーで入力を続けても閉じたままにし、トリガーを抜ける／
  // クリックでカーソルを置き直す／候補を確定すると解除する。
  const dismissedTriggerRef = useRef<string | null>(null);
  const listboxId = useId();
  // 2026-11-29 連続スイープ 1941 #7: maxLength はトリム後の長さで判定する
  // (サーバーは z.string().trim().max(500))。末尾の空白・改行は長さに数え
  // ないため、ネイティブの maxLength (生文字数で切る) は使わず、ここで
  // 切り詰める。超過分は末尾の非空白から削り、先頭・末尾の空白は残す。
  const composingRef = useRef(false);
  // 2026-12-07 日次 #8: 切り捨てが発生したらトーストで知らせる (従来は無言で
  // 削っていたため、貼り付けた長文の末尾が欠けたまま投稿されていた)。
  // 連続入力で毎回鳴らないよう、前回から 3 秒以内の切り捨てでは鳴らさない。
  const lastClampToastAtRef = useRef(0);
  const notifyTruncated = () => {
    const now = Date.now();
    if (now - lastClampToastAtRef.current < 3000) return;
    lastClampToastAtRef.current = now;
    window.dispatchEvent(new CustomEvent("app:toast", { detail: { text: `${maxLength}字を超えたため末尾を切りました`, kind: "discord" } }));
  };
  const clampMaxLength = (text: string): string => {
    if (maxLength == null) return text;
    const trimmed = text.trim();
    if (trimmed.length <= maxLength) return text;
    notifyTruncated();
    const lead = text.slice(0, text.length - text.trimStart().length);
    const trail = text.slice(text.trimEnd().length);
    // 2026-12-13 連続スイープ 1941 #32: UTF-16 slice だと上限境界の
    // 絵文字を割って高サロゲート単独が残るため、書記素単位で切る。
    return lead + sliceToMaxUnits(trimmed, maxLength) + trail;
  };

  // "mention" = @ユーザー検索, "emoji" = :カスタム絵文字, "command" = /ショートカットコマンド, "channel" = #チャンネル, "hashtag" = #ハッシュタグ
  const [mode, setMode] = useState<"mention" | "emoji" | "command" | "channel" | "hashtag" | null>(null);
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
    // Escape で閉じたトリガーと同じ位置なら開き直さない。
    const isDismissed = (key: string) => {
      if (dismissedTriggerRef.current === key) {
        closeDropdown();
        return true;
      }
      dismissedTriggerRef.current = null;
      return false;
    };
    const mention = detectMention(text, cursor);
    if (mention) {
      if (isDismissed(`mention:${mention.start}`)) return;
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
      if (isDismissed(`emoji:${emoji.start}`)) return;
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

    const channel = detectChannelTrigger(text, cursor);
    if (channel) {
      if (isDismissed(`channel:${channel.start}`)) return;
      // 2026-12-07 日次 #7: channels が渡されている入力欄 (サーバー内チャット)
      // では # はチャンネル補完のまま。渡されていない入力欄 (コンポーザー等)
      // では # をハッシュタグ補完にする (従来は無反応だった)。
      if (channels?.length) {
        const channelKey = `channel:${channel.start}:${channel.query}`;
        if (activeMentionRef.current !== channelKey) {
          activeMentionRef.current = channelKey;
          setHighlight(0);
        }
        setMode("channel");
        setTriggerStart(channel.start);
        setQuery(channel.query);
        return;
      }
      const hashtagKey = `hashtag:${channel.start}:${channel.query}`;
      if (activeMentionRef.current !== hashtagKey) {
        activeMentionRef.current = hashtagKey;
        setHighlight(0);
      }
      setMode("hashtag");
      setTriggerStart(channel.start);
      setQuery(channel.query);
      return;
    }

    const command = detectCommandTrigger(text, cursor);
    if (command) {
      if (isDismissed(`command:${command.start}`)) return;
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

    dismissedTriggerRef.current = null;
    closeDropdown();
  };

  const handleChange = (event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const text = event.target.value;
    // IME変換中は中間値をそのまま通す (変換中に弾くと IME が壊れるため)。
    // 確定時に handleCompositionEnd で切り詰める。
    const next = composingRef.current ? text : clampMaxLength(text);
    onChange(next);
    updateSuggestions(next, Math.min(event.target.selectionStart ?? next.length, next.length));
  };

  const handleCompositionEnd = (event: React.CompositionEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    composingRef.current = false;
    const text = event.currentTarget.value;
    const next = clampMaxLength(text);
    if (next !== text) onChange(next);
    // 変換確定後の本文で候補を更新する (変換中の候補クエリが残らないため)。
    updateSuggestions(next, Math.min(event.currentTarget.selectionStart ?? next.length, next.length));
  };

  const handleCursorChange = (event: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const target = event.currentTarget;
    updateSuggestions(target.value, target.selectionStart ?? target.value.length);
  };

  // クリックでカーソルを置き直したときは Escape の抑止を解いて開き直す
  // (keyup 経由では解かない。Escape 自体の keyup で開き直るため)。
  const handleClickCursor = (event: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    dismissedTriggerRef.current = null;
    handleCursorChange(event);
  };

  // D1: カーソル位置へテキストを挿入する（絵文字ピッカー用）。
  // 旧 insertEmoji は文末追記＋コロン囲みで「:😀:」のまま送られるバグがあった。
  // ここでは受け取った文字列をそのまま（Unicode絵文字は生文字、カスタム絵文字は :name: のまま）
  // カーソル位置へ挿入し、入力欄へフォーカスを戻す。
  const insertAtCursor = (inserted: string) => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? value.length;
    // 2026-12-13 連続スイープ 1941 #32: 絵文字ピッカー挿入もクランプを
    // 通す (従来は上限を超えて投稿ボタンが無効になっていた)。
    const next = clampMaxLength(value.slice(0, start) + inserted + value.slice(end));
    onChange(next);
    requestAnimationFrame(() => {
      const position = Math.min(start + inserted.length, next.length);
      input?.focus();
      input?.setSelectionRange(position, position);
      updateSuggestions(next, position);
    });
  };

  useImperativeHandle(ref, () => ({
    insertAtCursor,
    focus: () => inputRef.current?.focus(),
  }));

  // D1: 複数行 textarea は内容に合わせて自動で高さを伸ばす（上限 200px）。
  const renderTextarea = multiline || isMobileInput;
  useEffect(() => {
    const el = inputRef.current;
    if (!renderTextarea || !el || !(el instanceof HTMLTextAreaElement)) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [value, renderTextarea]);

  // D1: 画像ペースト／ドラッグ＆ドロップ。ファイルが含まれていれば
  // 親（コンポーザー）へ渡し、テキスト貼り付けは既定動作に任せる。
  const handlePaste = (event: React.ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (!onFiles) return;
    const files = Array.from(event.clipboardData?.files || []);
    if (files.length === 0) return;
    event.preventDefault();
    // 2026-12-15 連続スイープ 0341 #18: 画像+テキスト同時ペーストで
    // テキストが消えていた。ファイルは親へ渡しつつ、テキストは
    // カーソル位置へ挿入する (文字数クランプも通す)。
    const text = event.clipboardData?.getData("text/plain") || "";
    if (text) {
      const input = inputRef.current;
      const start = input?.selectionStart ?? value.length;
      const end = input?.selectionEnd ?? value.length;
      const next = clampMaxLength(value.slice(0, start) + text + value.slice(end));
      onChange(next);
      requestAnimationFrame(() => {
        const position = Math.min(start + text.length, next.length);
        input?.focus();
        input?.setSelectionRange(position, position);
        updateSuggestions(next, position);
      });
    }
    onFiles(files);
  };
  const handleDrop = (event: React.DragEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (!onFiles) return;
    const files = Array.from(event.dataTransfer?.files || []);
    if (files.length > 0) {
      event.preventDefault();
      // 2026-12-15 0341 #18: コンポーザー全体の drop ハンドラへ
      // バブルして二重添付にならないよう止める。
      event.stopPropagation();
      onFiles(files);
    }
  };
  const handleDragOver = (event: React.DragEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (onFiles && Array.from(event.dataTransfer?.types || []).includes("Files")) {
      event.preventDefault();
      event.stopPropagation();
    }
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

  // @メンション: サーバー検索(デバウンス付き)。
  // D1: serverMembers が渡されている場合はグローバル検索を使わず、
  // サーバーメンバー内だけで絞り込む（Discord と同じくサーバー外は出ない）。
  useEffect(() => {
    if (serverMembers) {
      setResults([]);
      setLoading(false);
      return;
    }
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
  }, [mode, query, serverMembers]);

  // D1: サーバー内メンション候補（クライアント側フィルタ）。
  // @ だけのときは先頭8人、文字入力時は表示名／ユーザー名の部分一致。
  const localMemberResults = useMemo<Suggestion[]>(() => {
    if (mode !== "mention" || query === null || !serverMembers?.length) return [];
    const q = query.toLowerCase();
    return serverMembers
      .filter((m: any) => {
        const name = String(m?.user?.displayName || "");
        const uname = String(m?.user?.username || "");
        return !q || name.toLowerCase().includes(q) || uname.toLowerCase().includes(q);
      })
      .slice(0, 8)
      .map((m: any) => ({
        id: m?.user?.id || m?.userId || String(m?.id || ""),
        username: m?.user?.username || "",
        displayName: m?.user?.displayName || m?.user?.username || "",
        avatarUrl: m?.user?.avatarUrl ?? null,
        isVerified: (m?.user as any)?.isVerified ?? null,
        isAdmin: (m?.user as any)?.isAdmin ?? null,
        color: topColorRole(m?.roles || [])?.color ?? null,
      }));
  }, [mode, query, serverMembers]);

  // D1: ロール候補。@ のクエリに部分一致するロールを出す。
  const roleResults = useMemo<RoleSuggestion[]>(() => {
    if (mode !== "mention" || query === null || !serverRoles?.length) return [];
    const q = query.toLowerCase();
    return serverRoles
      .filter((r: any) => !q || String(r?.name || "").toLowerCase().includes(q))
      .slice(0, 5)
      .map((r: any) => ({ id: String(r?.id), name: String(r?.name || ""), color: r?.color ?? null }));
  }, [mode, query, serverRoles]);

  // D1: # チャンネル候補（クライアント側フィルタ）。
  const channelResults = useMemo<ChannelSuggestion[]>(() => {
    if (mode !== "channel" || query === null || !channels?.length) return [];
    const q = query.toLowerCase();
    return channels
      .filter((c: any) => !q || String(c?.name || "").toLowerCase().includes(q))
      .slice(0, 8)
      .map((c: any) => ({ id: String(c?.id), name: String(c?.name || ""), type: c?.type }));
  }, [mode, query, channels]);

  // 2026-12-07 日次 #7: # ハッシュタグ候補。
  // 人気タグは /api/trending/hashtags、最近使ったタグはローカル保存から。
  // どちらも取れなければ空になり、ドロップダウンは出ない (無害)。
  type HashtagSuggestion = { tag: string; postCount?: number; recent?: boolean };
  const { data: trendingHashtags } = useSWR<{ trending?: { tag: string; postCount: number }[] }>(
    mode === "hashtag" ? "/api/trending/hashtags?limit=30" : null,
    emojiFetcher
  );
  const hashtagResults = useMemo<HashtagSuggestion[]>(() => {
    if (mode !== "hashtag" || query === null) return [];
    const q = query.toLowerCase();
    const recent = filterHashtagCandidates(getRecentHashtags(recentHashtagUserId), q).map((tag) => ({ tag, recent: true }));
    const trendingList = trendingHashtags?.trending ?? [];
    const trending = filterHashtagCandidates(
      trendingList.map((t) => t.tag),
      q
    )
      .filter((tag) => !recent.some((r) => r.tag === tag))
      .map((tag) => ({
        tag,
        postCount: trendingList.find((t) => t.tag === tag)?.postCount,
      }));
    return [...recent, ...trending].slice(0, 8);
  }, [mode, query, trendingHashtags, recentHashtagUserId]);

  // :絵文字 候補: 既に取得済みのサーバー絵文字一覧をクライアント側で前方一致フィルタするだけなので即時表示できる
  const emojiResults = useMemo(() => {
    if (mode !== "emoji" || query === null || !allEmojis?.length) return [];
    const q = query.toLowerCase();
    return allEmojis.filter((e) => e.name.toLowerCase().startsWith(q)).slice(0, 8);
  }, [mode, query, allEmojis]);

  // D1: :絵文字 候補に Unicode 絵文字も出す（キーワード／文字の部分一致）。
  // 旧実装はカスタム絵文字のみで、Unicode は候補に出なかった。
  const unicodeEmojiResults = useMemo(() => {
    if (mode !== "emoji" || query === null) return [];
    const q = query.toLowerCase();
    if (!q) return ALL_EMOJIS.slice(0, 8);
    return ALL_EMOJIS.filter(
      (e) => e.char.includes(q) || e.keywords.some((k) => k.toLowerCase().includes(q))
    ).slice(0, 8);
  }, [mode, query]);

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
    // 2026-12-13 連続スイープ 1941 #32: 補完挿入もクランプを通す
    // (従来は上限を超えたまま入り、投稿ボタンが無効になっていた)。
    const next = clampMaxLength(`${before}${inserted}${after}`);
    onChange(next);
    dismissedTriggerRef.current = null;
    closeDropdown();
    requestAnimationFrame(() => {
      const position = Math.min(before.length + inserted.length, next.length);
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

  // D1: Unicode 絵文字は :name: ではなく文字そのものを挿入する。
  const selectUnicodeEmoji = (char: string) => {
    replaceTriggerWithText(`${char} `);
  };

  const selectCommand = (cmd: ChatCommandMeta) => {
    replaceTriggerWithText(`${cmd.command} `);
  };

  // D1: ロールメンションは "@ロール名 " のテキスト挿入で完結する。
  // 注意：現状の extractMentions は ASCII ユーザー名のみ抽出するため、
  // ロールへの通知は飛ばない（補完のみの対応。通知対応は別途サーバー側の仕事）。
  const selectRole = (role: RoleSuggestion) => {
    replaceTriggerWithText(`@${role.name} `);
  };

  // D1: # チャンネルは "#チャンネル名 " のテキスト挿入で完結する。
  const selectChannel = (channel: ChannelSuggestion) => {
    replaceTriggerWithText(`#${channel.name} `);
  };

  // 2026-12-07 日次 #7: # ハッシュタグも "#タグ名 " のテキスト挿入で完結する。
  const selectHashtag = (tag: string) => {
    replaceTriggerWithText(`#${tag} `);
  };

  // 候補リスト全体を構築(特殊メンション → 実ユーザー の順)。
  // これを使って open 判定も行うので、特殊メンションのみが候補でも
  // ドロップダウンは表示される(ユーザーが @ を打った瞬間に候補を出したい)。
  // D1: serverMembers がある場合はローカル候補を使う。
  const mergedMentions = useMemo(
    () => [...specialResults, ...(serverMembers ? localMemberResults : results)],
    [specialResults, results, serverMembers, localMemberResults]
  );

  // 2026-12-04 11:41 #1: serverMembers があるとき fetch 効果は results を
  // 常に空にするため、描画もローカル候補を使う。mergedMentions と同じ順序・
  // 件数なので、ハイライト index (mentionUserOffset 基準) やキーボード移動・
  // aria-activedescendant と一致する。
  const displayedUserResults = serverMembers ? localMemberResults : results;

  const mentionOpen = mode === "mention" && query !== null && (loading || mergedMentions.length > 0 || roleResults.length > 0);
  const emojiOpen = mode === "emoji" && query !== null && (unicodeEmojiResults.length > 0 || emojiResults.length > 0);
  const channelOpen = mode === "channel" && query !== null && channelResults.length > 0;
  const commandOpen = mode === "command" && query !== null && commandResults.length > 0;
  // 2026-12-07 日次 #7: 候補が無ければ開かない (無害に何も出さない)。
  const hashtagOpen = mode === "hashtag" && query !== null && hashtagResults.length > 0;
  const open = mentionOpen || emojiOpen || channelOpen || commandOpen || hashtagOpen;
  const activeCount = mentionOpen
    ? mergedMentions.length + roleResults.length
    : emojiOpen
    ? unicodeEmojiResults.length + emojiResults.length
    : channelOpen
    ? channelResults.length
    : hashtagOpen
    ? hashtagResults.length
    : commandResults.length;

  // グローバル index でハイライトを制御するための先頭オフセット
  const mentionSpecialCount = mentionOpen ? specialResults.length : 0;
  const mentionUserOffset = mentionSpecialCount;
  const mentionRoleOffset = mentionOpen ? mergedMentions.length : 0;
  const emojiUnicodeCount = emojiOpen ? unicodeEmojiResults.length : 0;

  // 候補数が減ってハイライトが範囲外になったら先頭へ戻す
  // (Enter で存在しない候補を確定しようとして無反応になるため)。
  useEffect(() => {
    if (open && activeCount > 0 && highlight >= activeCount) setHighlight(0);
  }, [open, activeCount, highlight]);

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
    // 2026-12-13 日次 #3: IME 変換中は一切処理しない。変換確定の Enter が
    // 送信・候補確定になり、矢印キーも IME の候補移動と競合していた。
    // isComposing が立たない環境向けに composingRef も併せて見る。
    if (event.nativeEvent.isComposing || composingRef.current) return;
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
      // 2026-12-14 連続スイープ 1941 #5: 候補確定は修飾キーなしの
      // Enter/Tab のみ。Shift+Enter は改行、Ctrl/Cmd+Enter は送信
      // (下の分岐)、Shift+Tab はフォーカス移動に譲る。
      if (
        (event.key === "Enter" || event.key === "Tab") &&
        !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
        activeCount > 0
      ) {
        event.preventDefault();
        if (mentionOpen) {
          if (highlight < mergedMentions.length) {
            const target = mergedMentions[highlight];
            if (target) selectUser(target);
          } else {
            const role = roleResults[highlight - mentionRoleOffset];
            if (role) selectRole(role);
          }
        }
        else if (emojiOpen) {
          if (highlight < emojiUnicodeCount) selectUnicodeEmoji(unicodeEmojiResults[highlight].char);
          else selectEmoji(emojiResults[highlight - emojiUnicodeCount]);
        }
        else if (channelOpen) selectChannel(channelResults[highlight]);
        else if (hashtagOpen) {
          const tag = hashtagResults[highlight];
          if (tag) selectHashtag(tag.tag);
        }
        else selectCommand(commandResults[highlight]);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        // 候補だけ閉じる。伝播させると投稿モーダルまで閉じてしまう。
        event.stopPropagation();
        // 閉じたトリガーを記録する (直後の keyup 再検出で開き直さない)。
        if (mode !== null && triggerStart >= 0) {
          dismissedTriggerRef.current = `${mode === "hashtag" ? "channel" : mode}:${triggerStart}`;
        }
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
        dismissedTriggerRef.current = null;
        closeDropdown();
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  const sharedProps = {
    value,
    placeholder,
    // 2026-11-29 連続スイープ 1941 #7: ネイティブの maxLength は生文字数で
    // 切るため使わない (トリム後長さの判定は handleChange で行う)。
    autoFocus,
    className: className || "input",
    onChange: handleChange,
    onCompositionStart: () => {
      composingRef.current = true;
    },
    onCompositionEnd: handleCompositionEnd,
    onClick: handleClickCursor,
    onKeyUp: handleCursorChange,
    onKeyDown: handleKeyDown,
    onPaste: handlePaste,
    onDrop: handleDrop,
    onDragOver: handleDragOver,
    onBlur: (event: React.FocusEvent<HTMLTextAreaElement | HTMLInputElement>) => {
      dismissedTriggerRef.current = null;
      closeDropdown();
      onBlur?.(event);
    },
    onFocus,
    role: "combobox",
    "aria-autocomplete": "list" as const,
    "aria-expanded": open,
    "aria-controls": open ? listboxId : undefined,
    "aria-activedescendant":
      open
        ? mentionOpen
          ? highlight < mergedMentions.length
            ? (mergedMentions[highlight] ? `${listboxId}-${mergedMentions[highlight].id}` : undefined)
            : (roleResults[highlight - mentionRoleOffset] ? `${listboxId}-role-${roleResults[highlight - mentionRoleOffset].id}` : undefined)
          : emojiOpen
          ? highlight < emojiUnicodeCount
            ? `${listboxId}-uni-${highlight}`
            : (emojiResults[highlight - emojiUnicodeCount] ? `${listboxId}-${emojiResults[highlight - emojiUnicodeCount].id}` : undefined)
          : channelOpen
          ? (channelResults[highlight] ? `${listboxId}-channel-${channelResults[highlight].id}` : undefined)
          : hashtagOpen
          ? (hashtagResults[highlight] ? `${listboxId}-hashtag-${hashtagResults[highlight].tag}` : undefined)
          : (commandResults[highlight] ? `${listboxId}-${commandResults[highlight].command}` : undefined)
        : undefined,
  };

  const dropdownPositionClass = dropUp ? "bottom-full mb-1" : "top-full mt-1";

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
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-80 max-w-[calc(100vw-5.5rem)] dropdown-menu z-50`}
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
          {loading && displayedUserResults.length === 0 && specialResults.length === 0 && (
            <div className="suggest-row text-xs text-muted">検索中...</div>
          )}
          {displayedUserResults.map((user, offset) => {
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
                  {user.avatarUrl && isAllowedPostImageUrl(user.avatarUrl) ? (
                    <img loading="lazy" src={optimizedAvatarUrl(user.avatarUrl, 64)} className="w-full h-full object-cover" alt="" />
                  ) : (
                    user.displayName?.[0]
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div
                    className="suggest-primary font-medium inline-flex items-center gap-1"
                    style={user.color ? { color: user.color } : undefined}
                  >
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
          {/* D1: ロール候補（@ の後にロール名で絞り込める）。 */}
          {roleResults.map((role, offset) => {
            const index = mentionRoleOffset + offset;
            return (
              <button
                id={`${listboxId}-role-${role.id}`}
                key={`role-${role.id}`}
                type="button"
                role="option"
                aria-selected={index === highlight}
                onMouseDown={(event) => {
                  event.preventDefault();
                  selectRole(role);
                }}
                onMouseEnter={() => setHighlight(index)}
                className={`suggest-row w-full text-left text-sm transition-colors ${
                  index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
                }`}
              >
                <span
                  aria-hidden
                  className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0"
                  style={{ backgroundColor: role.color || "var(--bg-tertiary)", color: "#fff" }}
                >
                  @
                </span>
                <div className="min-w-0 flex-1">
                  <div
                    className="suggest-primary font-medium"
                    style={role.color ? { color: role.color } : undefined}
                  >
                    @{role.name}
                  </div>
                  <div className="suggest-secondary">ロール</div>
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
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-64 max-w-[calc(100vw-5.5rem)] dropdown-menu z-50`}
        >
          {/* D1: Unicode 絵文字（:キーワード で検索。選ぶと文字そのものを挿入）。 */}
          {unicodeEmojiResults.map((emoji, index) => (
            <button
              id={`${listboxId}-uni-${index}`}
              key={`uni-${emoji.char}`}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectUnicodeEmoji(emoji.char);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`suggest-row w-full text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <span className="text-xl leading-none shrink-0 w-6 text-center">{emoji.char}</span>
              <div className="min-w-0 flex-1">
                <div className="suggest-primary font-medium">{emoji.char}</div>
                <div className="suggest-secondary">{emoji.keywords.slice(0, 3).join("・")}</div>
              </div>
            </button>
          ))}
          {emojiResults.map((emoji, offset) => {
            const index = emojiUnicodeCount + offset;
            return (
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
              {/* B1以前の任意ホスト絵文字は画像を描かず :name: だけ出す。 */}
              {isAllowedPostImageUrl(emoji.imageUrl) ? (
                <img loading="lazy" src={optimizedImageUrl(emoji.imageUrl, 64)} className="w-6 h-6 object-contain shrink-0" alt={emoji.name} />
              ) : (
                <span className="w-6 h-6 shrink-0 flex items-center justify-center text-xs font-bold bg-tertiary rounded">:</span>
              )}
              <div className="min-w-0 flex-1">
                <div className="suggest-primary font-medium">:{emoji.name}:</div>
                {emoji.server?.name && (
                  <div className="suggest-secondary">{emoji.server.name}</div>
                )}
              </div>
            </button>
            );
          })}
        </div>
      )}
      {channelOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-80 max-w-[calc(100vw-5.5rem)] dropdown-menu z-50`}
        >
          {channelResults.map((channel, index) => (
            <button
              id={`${listboxId}-channel-${channel.id}`}
              key={channel.id}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectChannel(channel);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`suggest-row w-full text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <span
                aria-hidden
                className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 bg-tertiary"
              >
                <Hash size={13} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="suggest-primary font-medium">#{channel.name}</div>
                <div className="suggest-secondary">
                  {channel.type === "voice" ? "ボイスチャンネル" : "テキストチャンネル"}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
      {hashtagOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-80 max-w-[calc(100vw-5.5rem)] dropdown-menu z-50`}
        >
          {hashtagResults.map((item, index) => (
            <button
              id={`${listboxId}-hashtag-${item.tag}`}
              key={item.tag}
              type="button"
              role="option"
              aria-selected={index === highlight}
              onMouseDown={(event) => {
                event.preventDefault();
                selectHashtag(item.tag);
              }}
              onMouseEnter={() => setHighlight(index)}
              className={`suggest-row w-full text-left text-sm transition-colors ${
                index === highlight ? "bg-tertiary" : "hover:bg-tertiary/60"
              }`}
            >
              <span
                aria-hidden
                className="w-6 h-6 rounded-full flex items-center justify-center text-[11px] font-bold shrink-0 bg-tertiary"
              >
                <Hash size={13} />
              </span>
              <div className="min-w-0 flex-1">
                <div className="suggest-primary font-medium">#{item.tag}</div>
                <div className="suggest-secondary">
                  {item.recent ? "最近使ったタグ" : item.postCount != null ? `${item.postCount}件の投稿` : "ハッシュタグ"}
                </div>
              </div>
            </button>
          ))}
        </div>
      )}
      {commandOpen && (
        <div
          id={listboxId}
          role="listbox"
          className={`suggest-list absolute ${dropdownPositionClass} left-0 w-80 max-w-[calc(100vw-5.5rem)] dropdown-menu z-50`}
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
});

export default MentionInput;
