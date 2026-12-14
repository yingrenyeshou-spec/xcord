// Wiki 本文エディタ (2026-12-14 MediaWiki化)。
// ツールバーで見出し・太字・表・プロフィール枠をワンタップ挿入し、
// 画像はボタン / ドラッグ&ドロップ / 貼り付けでアップロードして
// 本文横のサムネイル (説明付き) として挿入する。
"use client";
import { useRef, useState, type DragEvent, type ClipboardEvent } from "react";
import {
  Bold,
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
} from "lucide-react";

const inputCls =
  "w-full rounded-b-lg border border-app bg-secondary px-3 py-2 text-sm outline-none focus:border-[var(--accent)] resize-y font-mono";

type Props = {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  rows?: number;
};

export default function WikiEditor({ value, onChange, maxLength, rows = 18 }: Props) {
  const taRef = useRef<HTMLTextAreaElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const valueRef = useRef(value);
  valueRef.current = value;
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);

  function setValue(next: string, caret?: number) {
    const clipped = next.slice(0, maxLength);
    valueRef.current = clipped;
    onChange(clipped);
    if (caret !== undefined) {
      requestAnimationFrame(() => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        const pos = Math.min(caret, clipped.length);
        ta.setSelectionRange(pos, pos);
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
    "inline-flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-bold hover:bg-tertiary disabled:opacity-50";

  return (
    <div>
      <div className="flex flex-wrap items-center gap-0.5 rounded-t-lg border border-b-0 border-app bg-secondary px-1.5 py-1">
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
        <span className="mx-1 h-5 w-px bg-[var(--border)]" aria-hidden />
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
          onChange={(e) => onChange(e.target.value)}
          onPaste={onPaste}
          maxLength={maxLength}
          rows={rows}
          placeholder={"本文を書く\n\n## 見出し\n画像はここにドラッグ&ドロップ、または貼り付け"}
          className={inputCls}
        />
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
