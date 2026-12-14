// Wiki 本文エディタ (2026-12-14 MediaWiki化)。
// ツールバーで見出し・太字・表・プロフィール枠をワンタップ挿入し、
// 画像はボタン / ドラッグ&ドロップ / 貼り付けでアップロードして
// 本文横のサムネイル (説明付き) として挿入する。
// [[ と打つと記事リンク補完 (GET /api/wiki?q=&limit=8) が開き、
// クリック / Enter で [[slug|タイトル]] を挿入する (Esc で閉じる)。
"use client";
import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from "react";
import {
  Bold,
  BookOpen,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Loader2,
  Quote,
  Table,
  SquareUser,
  Images,
  Tag,
} from "lucide-react";

const inputCls =
  "w-full rounded-b-lg border border-app bg-secondary px-3 py-2 text-sm outline-none focus:border-[var(--accent)] resize-y font-mono";

type Props = {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  rows?: number;
};

type LinkSuggestion = { slug: string; title: string };
/** 補完中の [[ の位置と入力中文字列。 */
type LinkContext = { start: number; query: string };

/**
 * カーソル直前の [[... を補完対象として取り出す。
 * 閉じ括弧・改行・パイプを含む場合やカテゴリ指定は対象外。
 */
function findLinkContext(text: string, caret: number): LinkContext | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("[[");
  if (start === -1) return null;
  const query = before.slice(start + 2);
  if (query.length > 100 || /[\[\]\n|]/.test(query)) return null;
  if (/^(カテゴリ|Category)\s*[:：]/i.test(query)) return null;
  return { start, query };
}

/** textarea 内のカーソル座標 (ミラー要素で測る。失敗時は左上)。 */
function caretPosition(ta: HTMLTextAreaElement, caret: number): { left: number; top: number } {
  try {
    const style = window.getComputedStyle(ta);
    const mirror = document.createElement("div");
    mirror.style.position = "absolute";
    mirror.style.top = "0";
    mirror.style.left = "0";
    mirror.style.visibility = "hidden";
    mirror.style.whiteSpace = "pre-wrap";
    mirror.style.overflowWrap = "break-word";
    mirror.style.width = `${ta.clientWidth}px`;
    mirror.style.font = style.font;
    mirror.style.lineHeight = style.lineHeight;
    mirror.style.padding = style.padding;
    mirror.style.border = style.border;
    mirror.style.boxSizing = "border-box";
    mirror.textContent = ta.value.slice(0, caret);
    const marker = document.createElement("span");
    marker.textContent = "\u200b";
    mirror.appendChild(marker);
    document.body.appendChild(mirror);
    const lineHeight = Number.parseFloat(style.lineHeight) || 20;
    const left = marker.offsetLeft - ta.scrollLeft;
    const caretTop = marker.offsetTop - ta.scrollTop;
    document.body.removeChild(mirror);
    const width = Math.min(288, ta.clientWidth - 16);
    const clampedLeft = Math.max(8, Math.min(left, Math.max(8, ta.clientWidth - width - 8)));
    // 下に置くと textarea の下端を超える場合はカーソルの上に開く。
    const top =
      caretTop + lineHeight + 260 > ta.clientHeight && caretTop > 260
        ? caretTop - 264
        : caretTop + lineHeight + 4;
    return { left: clampedLeft, top: Math.max(4, top) };
  } catch {
    return { left: 8, top: 8 };
  }
}

export default function WikiEditor({ value, onChange, maxLength, rows = 18 }: Props) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [linkCtx, setLinkCtx] = useState<LinkContext | null>(null);
  const [suggestions, setSuggestions] = useState<LinkSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const [linkLoading, setLinkLoading] = useState(false);
  const [dropdownPos, setDropdownPos] = useState({ left: 8, top: 8 });
  // Esc で閉じた [[ の位置。同じ [[ の間は開き直さない。
  const dismissedStartRef = useRef<number | null>(null);

  function setValue(next: string, caret?: number, caretEnd?: number) {
    const clipped = next.slice(0, maxLength);
    valueRef.current = clipped;
    onChange(clipped);
    if (caret !== undefined) {
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        const pos = Math.min(caret, clipped.length);
        const end = Math.min(caretEnd ?? caret, clipped.length);
        ta.setSelectionRange(pos, end);
      });
    }
  }

  function selection() {
    const ta = taRef.current;
    const v = valueRef.current;
    if (!ta) return { start: v.length, end: v.length, text: "" };
    return {
      start: ta.selectionStart ?? v.length,
      end: ta.selectionEnd ?? v.length,
      text: v.slice(ta.selectionStart ?? 0, ta.selectionEnd ?? 0),
    };
  }

  /** 選択範囲を記号で囲む (未選択なら見本を入れて選択しやすくする)。 */
  function wrap(before: string, after: string, sample: string) {
    const { start, end, text } = selection();
    const inner = text || sample;
    const v = valueRef.current;
    setValue(v.slice(0, start) + before + inner + after + v.slice(end), start + before.length + inner.length);
  }

  /** 現在行の先頭に見出し等の記号を付ける。 */
  function prefixLine(prefix: string, sample: string) {
    const { start, text } = selection();
    const v = valueRef.current;
    const lineStart = v.lastIndexOf("\n", start - 1) + 1;
    const lineEndIdx = v.indexOf("\n", start);
    const lineEnd = lineEndIdx === -1 ? v.length : lineEndIdx;
    const line = v.slice(lineStart, lineEnd).replace(/^#{1,6}\s+/, "");
    const body = text && line.includes(text) ? line : line || sample;
    const next = v.slice(0, lineStart) + prefix + body + v.slice(lineEnd);
    setValue(next, lineStart + prefix.length + body.length);
  }

  /** カーソル位置にブロックを挿入する (前後に空行を確保)。 */
  function insertBlock(block: string) {
    const { start, end } = selection();
    const v = valueRef.current;
    const before = v.slice(0, start);
    const after = v.slice(end);
    const lead = before === "" || before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    const tail = after === "" || after.startsWith("\n") ? "\n" : "\n\n";
    setValue(before + lead + block + tail + after, before.length + lead.length + block.length);
  }

  // --- 記事リンク補完 -------------------------------------------------

  /** 現在のカーソル位置から補完を開く/閉じるを判定する。 */
  function updateLinkContext(text: string, caret: number) {
    const ctx = findLinkContext(text, caret);
    if (!ctx) {
      dismissedStartRef.current = null;
      setLinkCtx(null);
      return;
    }
    if (dismissedStartRef.current === ctx.start) {
      setLinkCtx(null);
      return;
    }
    setLinkCtx((prev) =>
      prev && prev.start === ctx.start && prev.query === ctx.query ? prev : ctx
    );
    const ta = taRef.current;
    if (ta) setDropdownPos(caretPosition(ta, caret));
  }

  // 入力中文字列をデバウンスして候補を取得する。失敗しても編集は止めない。
  useEffect(() => {
    if (!linkCtx) {
      setSuggestions([]);
      setLinkLoading(false);
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      setLinkLoading(true);
      const q = encodeURIComponent(linkCtx.query.trim());
      fetch(`/api/wiki?q=${q}&limit=8`, { signal: controller.signal })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((data) => {
          const pages: unknown = data?.pages;
          const list: LinkSuggestion[] = Array.isArray(pages)
            ? pages
                .filter(
                  (p): p is LinkSuggestion =>
                    !!p &&
                    typeof (p as LinkSuggestion).slug === "string" &&
                    typeof (p as LinkSuggestion).title === "string"
                )
                .slice(0, 8)
                .map((p) => ({ slug: p.slug, title: p.title }))
            : [];
          setSuggestions(list);
          setActiveIndex(0);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSuggestions([]);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLinkLoading(false);
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [linkCtx]);

  function closeLinkDropdown(dismiss: boolean) {
    if (dismiss && linkCtx) dismissedStartRef.current = linkCtx.start;
    setLinkCtx(null);
    setSuggestions([]);
  }

  /** 候補を [[slug|タイトル]] として挿入する。 */
  function insertSuggestion(s: LinkSuggestion) {
    if (!linkCtx) return;
    const ta = taRef.current;
    const v = valueRef.current;
    const caret = ta?.selectionStart ?? linkCtx.start + 2 + linkCtx.query.length;
    // カーソル直後に ]] が既にある場合は二重にならないよう取り込む。
    const end = v.startsWith("]]", caret) ? caret + 2 : caret;
    const slug = s.slug.replace(/[\[\]|\n]/g, "");
    const title = s.title.replace(/[\[\]|\n]/g, "");
    const link = `[[${slug}|${title}]]`;
    closeLinkDropdown(false);
    dismissedStartRef.current = null;
    setValue(v.slice(0, linkCtx.start) + link + v.slice(end), linkCtx.start + link.length);
  }

  /** ツールバー「記事リンク」: [[ を挿入して補完を開く (選択中文字列は検索語にする)。 */
  function insertArticleLink() {
    const { start, end, text } = selection();
    const query = /[\[\]\n|]/.test(text) ? "" : text;
    const v = valueRef.current;
    dismissedStartRef.current = null;
    setValue(v.slice(0, start) + "[[" + query + v.slice(end), start + 2 + query.length);
    setLinkCtx({ start, query });
    const ta = taRef.current;
    if (ta) {
      requestAnimationFrame(() => {
        if (taRef.current) setDropdownPos(caretPosition(taRef.current, start + 2 + query.length));
      });
    }
  }

  /** ツールバー「カテゴリ」: 末尾に [[カテゴリ:名前]] をブロック挿入し「名前」を選択する。 */
  function insertCategory() {
    const v = valueRef.current;
    const block = "[[カテゴリ:名前]]";
    const lead = v === "" || v.endsWith("\n\n") ? "" : v.endsWith("\n") ? "\n" : "\n\n";
    const nameStart = v.length + lead.length + "[[カテゴリ:".length;
    closeLinkDropdown(false);
    setValue(v + lead + block + "\n", nameStart, nameStart + "名前".length);
    requestAnimationFrame(() => {
      const ta = taRef.current;
      if (ta) ta.scrollTop = ta.scrollHeight;
    });
  }

  function onTextareaChange(text: string, caret: number) {
    onChange(text);
    updateLinkContext(text, caret);
  }

  function onTextareaKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!linkCtx) return;
    // IME 変換確定の Enter 等は補完に使わない。
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Escape") {
      e.preventDefault();
      closeLinkDropdown(true);
      return;
    }
    if (suggestions.length === 0) return; // 候補なしでは Enter 等を通常通り通す
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      insertSuggestion(suggestions[Math.min(activeIndex, suggestions.length - 1)]);
    }
  }

  async function uploadImages(files: File[]) {
    const images = files.filter((f) => f.type.startsWith("image/"));
    if (images.length === 0) return;
    setUploadError(null);
    // /api/upload はユーザー同時1件までなので順番に送る。
    for (const file of images) {
      setUploading((n) => n + 1);
      try {
        const form = new FormData();
        form.append("file", file);
        form.append("folder", "wiki");
        const r = await fetch("/api/upload", { method: "POST", body: form });
        const data = await r.json().catch(() => null);
        if (!r.ok || !data?.url) {
          setUploadError(data?.error || `画像をアップロードできませんでした (${r.status})`);
          continue;
        }
        const caption = file.name.replace(/\.[^.]+$/, "").replace(/[\[\]()"]/g, "").slice(0, 80) || "画像";
        insertBlock(`![${caption}](${data.url} "right")`);
      } catch {
        setUploadError("画像をアップロードできませんでした");
      } finally {
        setUploading((n) => Math.max(0, n - 1));
      }
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void uploadImages([...e.dataTransfer.files]);
  }

  function onPaste(e: ClipboardEvent) {
    const files = [...e.clipboardData.files].filter((f) => f.type.startsWith("image/"));
    if (files.length > 0) {
      e.preventDefault();
      void uploadImages(files);
    }
  }

  const btn =
    "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 py-1.5 text-xs font-bold hover:bg-tertiary disabled:opacity-50";

  return (
    <div>
      <div className="sticky top-0 z-20 flex flex-nowrap items-center gap-0.5 overflow-x-auto rounded-t-lg border border-b-0 border-app bg-secondary px-1.5 py-1 shadow-sm">
        <button type="button" className={btn} title="見出し" onClick={() => prefixLine("## ", "見出し")}>
          <Heading2 size={15} />見出し
        </button>
        <button type="button" className={btn} title="小見出し" onClick={() => prefixLine("### ", "小見出し")}>
          <Heading3 size={15} />小見出し
        </button>
        <button type="button" className={btn} title="太字" onClick={() => wrap("**", "**", "太字")}>
          <Bold size={15} />
        </button>
        <button type="button" className={btn} title="斜体" onClick={() => wrap("*", "*", "斜体")}>
          <Italic size={15} />
        </button>
        <button
          type="button"
          className={btn}
          title="リンク"
          onClick={() => {
            const { text } = selection();
            wrap("[", "](https://)", text || "リンク");
          }}
        >
          <Link2 size={15} />
        </button>
        <button
          type="button"
          className={btn}
          title="記事リンク（[[ から記事を選ぶ）"
          onClick={insertArticleLink}
        >
          <BookOpen size={15} />記事リンク
        </button>
        <button type="button" className={btn} title="箇条書き" onClick={() => insertBlock("- 項目\n- 項目")}>
          <List size={15} />
        </button>
        <button type="button" className={btn} title="番号付きリスト" onClick={() => insertBlock("1. 項目\n2. 項目")}>
          <ListOrdered size={15} />
        </button>
        <button type="button" className={btn} title="引用" onClick={() => prefixLine("> ", "引用")}>
          <Quote size={15} />
        </button>
        <button
          type="button"
          className={btn}
          title="表"
          onClick={() => insertBlock("| 項目 | 内容 |\n| --- | --- |\n|  |  |")}
        >
          <Table size={15} />表
        </button>
        <span className="mx-1 h-5 w-px shrink-0 bg-[var(--border)]" aria-hidden />
        <button
          type="button"
          className={btn}
          title="画像を貼る（ドラッグ&ドロップ・貼り付けも可）"
          disabled={uploading > 0}
          onClick={() => fileRef.current?.click()}
        >
          {uploading > 0 ? <Loader2 size={15} className="animate-spin" /> : <ImagePlus size={15} />}
          画像
        </button>
        <button
          type="button"
          className={btn}
          title="プロフィール枠（画像の下に情報を並べる）"
          onClick={() =>
            insertBlock(
              "{{infobox\ntitle=名前\nimage=\ncaption=\n生年月日=\n出身=\n所属=\n}}"
            )
          }
        >
          <SquareUser size={15} />プロフィール
        </button>
        <button
          type="button"
          className={btn}
          title="ギャラリー"
          onClick={() => insertBlock("{{gallery\n|説明\n|説明\n}}")}
        >
          <Images size={15} />ギャラリー
        </button>
        <button
          type="button"
          className={btn}
          title="カテゴリ（末尾に [[カテゴリ:名前]] を入れる）"
          onClick={insertCategory}
        >
          <Tag size={15} />カテゴリ
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            void uploadImages([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>
      <div
        className="relative"
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <textarea
          ref={taRef}
          value={value}
          onChange={(e) => onTextareaChange(e.target.value, e.target.selectionStart ?? e.target.value.length)}
          onKeyDown={onTextareaKeyDown}
          onSelect={(e) =>
            updateLinkContext(e.currentTarget.value, e.currentTarget.selectionStart ?? 0)
          }
          onScroll={(e) => {
            if (linkCtx) {
              setDropdownPos(
                caretPosition(e.currentTarget, e.currentTarget.selectionStart ?? 0)
              );
            }
          }}
          onBlur={() => closeLinkDropdown(false)}
          onPaste={onPaste}
          maxLength={maxLength}
          rows={rows}
          placeholder={"本文を書く\n\n## 見出し\n画像はここにドラッグ&ドロップ、または貼り付け"}
          className={inputCls}
        />
        {linkCtx && (
          <div
            role="listbox"
            aria-label="記事リンク候補"
            className="absolute z-30 max-h-64 w-72 max-w-[calc(100%-1rem)] overflow-y-auto rounded-lg border border-app bg-primary p-1 shadow-xl"
            style={{ left: dropdownPos.left, top: dropdownPos.top }}
          >
            {suggestions.length > 0 ? (
              suggestions.map((s, i) => (
                <button
                  key={s.slug}
                  type="button"
                  role="option"
                  aria-selected={i === activeIndex}
                  className={`flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm ${
                    i === activeIndex ? "bg-tertiary" : "hover:bg-tertiary"
                  }`}
                  onMouseEnter={() => setActiveIndex(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    insertSuggestion(s);
                  }}
                >
                  <span className="min-w-0 flex-1 truncate font-bold">{s.title}</span>
                  <span className="shrink-0 truncate text-xs opacity-60">{s.slug}</span>
                </button>
              ))
            ) : (
              <p className="px-2 py-1.5 text-xs opacity-70">
                {linkLoading ? "候補を探しています…" : "候補がありません"}
              </p>
            )}
          </div>
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-b-lg border-2 border-dashed border-[var(--accent)] bg-secondary/80 text-sm font-bold">
            <ImagePlus size={20} className="mr-2" />画像を貼る
          </div>
        )}
        {uploading > 0 && (
          <p className="absolute bottom-2 right-3 inline-flex items-center gap-1 rounded-full bg-secondary px-2.5 py-1 text-xs font-bold">
            <Loader2 size={13} className="animate-spin" />アップロード中…
          </p>
        )}
      </div>
      {uploadError && <p className="mt-1 text-xs text-error">{uploadError}</p>}
    </div>
  );
}
