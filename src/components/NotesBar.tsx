"use client";
// ノートバー: Instagramのストーリーズ風の横スクロール。
// 問題点だった「コンポーザーがドロップダウンで崩れる」を修正し、
// ノート作成はモーダルダイアログとして表示する。
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { useSession } from "next-auth/react";
import { Plus, Send, Trash2, UsersRound, X, PenLine, Image as ImageIcon, Music, Play } from "lucide-react";
import Avatar from "@/components/Avatar";
import GifPicker from "@/components/GifPicker";
import { getSocket } from "@/lib/socket";
import { useMeCached } from "@/hooks/useSharedData";
import { ALL_MUSIC_SONGS, getMusicArtist, getMusicSong } from "@/lib/musicLibrary";
import { playIllitQueue } from "@/lib/illitBgm";
import { isAllowedPostImageUrl } from "@/lib/imagekitUrl";

const fetcher = (url: string) => fetch(url).then((r) => r.json());
const MAX_LEN = 60;

// ノートに付けた GIF / 曲の表示。曲はグローバルプレイヤーで再生する。
// バブル自体がリンク (<a href=/dm/...>) の場合があるため、再生ボタンは
// 遷移を止める。
function NoteMedia({ note }: { note: { gifUrl?: string | null; songId?: string | null } }) {
  const song = note.songId ? getMusicSong(note.songId) : undefined;
  if (!note.gifUrl && !song) return null;
  return (
    <>
      {note.gifUrl && isAllowedPostImageUrl(note.gifUrl) && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={note.gifUrl}
          alt="ノートのGIF"
          className="w-16 h-16 object-cover rounded-lg border border-app"
          loading="lazy"
        />
      )}
      {song && (
        <button
          type="button"
          className="max-w-[68px] inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--accent)]/10 text-[var(--accent)] border border-[var(--accent)]/30 hover:bg-[var(--accent)]/20"
          title={`${song.title} - ${getMusicArtist(song.artist).name}`}
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            playIllitQueue([song.id], 0, { fromStart: true });
          }}
        >
          <Play size={9} className="shrink-0" />
          <span className="truncate">{song.title}</span>
        </button>
      )}
    </>
  );
}

export default function NotesBar() {
  const { data: session } = useSession();
  const meId = session?.user?.id;
  // /api/me は SidebarNav が 120 秒でポーリングしているため、ここは
  // キャッシュ読み取りのみ (重複ポーリング防止)。
  const { data: meProfile } = useMeCached();
  const { data, mutate } = useSWR("/api/notes", fetcher, { refreshInterval: 60000 });
  const [modalOpen, setModalOpen] = useState(false);
  const [text, setText] = useState("");
  const [visibility, setVisibility] = useState<"followers" | "close">("followers");
  const [gifUrl, setGifUrl] = useState<string | null>(null);
  const [songId, setSongId] = useState<string | null>(null);
  const [showGif, setShowGif] = useState(false);
  const [showMusic, setShowMusic] = useState(false);
  const [musicQuery, setMusicQuery] = useState("");
  const [busy, setBusy] = useState(false);

  const notes: any[] = Array.isArray(data) ? data : [];
  const myNote = notes.find((n) => n.authorId === meId);
  const otherNotes = notes.filter((n) => n.authorId !== meId);

  useEffect(() => {
    if (myNote) {
      setText(myNote.text);
      setVisibility(myNote.visibility);
      setGifUrl(myNote.gifUrl ?? null);
      setSongId(myNote.songId ?? null);
    }
  }, [myNote?.id]);

  useEffect(() => {
    const s = getSocket();
    const onNew = () => mutate();
    s.on("note:new", onNew);
    return () => { s.off("note:new", onNew); };
  }, [mutate]);

  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setModalOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modalOpen]);

  if (!meId) return null;

  // モーダルを開くときは既存ノートの内容で初期化する (新規なら空)。
  const openModal = () => {
    setText(myNote?.text ?? "");
    setVisibility(myNote?.visibility ?? "followers");
    setGifUrl(myNote?.gifUrl ?? null);
    setSongId(myNote?.songId ?? null);
    setShowGif(false);
    setShowMusic(false);
    setMusicQuery("");
    setModalOpen(true);
  };

  const post = async () => {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/notes", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: text.trim(), gifUrl, songId, visibility }),
      });
      if (res.ok) { setModalOpen(false); mutate(); }
    } finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await fetch("/api/notes", { method: "DELETE" });
      setText(""); setGifUrl(null); setSongId(null); setModalOpen(false); mutate();
    } finally { setBusy(false); }
  };

  // 曲ピッカーの検索結果 (タイトル/アーティスト名で部分一致、上限 8 件)。
  const musicResults = (() => {
    const q = musicQuery.trim().toLowerCase();
    const list = q
      ? ALL_MUSIC_SONGS.filter((s) => {
          const artistName = getMusicArtist(s.artist).name.toLowerCase();
          return s.title.toLowerCase().includes(q) || artistName.includes(q);
        })
      : ALL_MUSIC_SONGS.slice(0, 8);
    return list.slice(0, 8);
  })();

  const selectedSong = songId ? getMusicSong(songId) : undefined;

  return (
    <>
      {/* ===== ノートスクロールバー ===== */}
      <div className="notes-bar" role="region" aria-label="ノート">
        {/* 自分のノート/作成ボタン */}
        <button
          type="button"
          className="notes-item notes-item-self"
          onClick={openModal}
          aria-label={myNote ? "ノートを編集" : "ノートを作成"}
        >
          <div className="notes-avatar-wrap">
            <Avatar
              src={meProfile?.avatarUrl || session?.user?.image}
              name={meProfile?.displayName || session?.user?.name}
              size={52}
            />
            <span className="notes-add-btn" aria-hidden>
              {myNote ? <PenLine size={11} /> : <Plus size={11} />}
            </span>
          </div>
          {myNote ? (
            <>
              <span className="notes-bubble">{myNote.text}</span>
              <NoteMedia note={myNote} />
            </>
          ) : (
            <span className="notes-label">ノートを作成</span>
          )}
        </button>

        {/* 他人のノート */}
        {otherNotes.map((n) => (
          <a key={n.id} href={`/dm/${n.authorId}`} className="notes-item">
            <div className="notes-avatar-wrap">
              <Avatar src={n.author.avatarUrl} name={n.author.displayName} size={52} />
              {/* オンライン感のあるリングを表示 */}
              <span className="notes-ring" aria-hidden />
            </div>
            <span className="notes-bubble notes-bubble-other">{n.text}</span>
            <NoteMedia note={n} />
          </a>
        ))}
      </div>

      {/* ===== ノート作成モーダル ===== */}
      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: "rgba(0,0,0,0.72)" }}
          onClick={(e) => e.target === e.currentTarget && setModalOpen(false)}
        >
          <div className="notes-modal max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain" role="dialog" aria-modal aria-label="ノートを作成">
            {/* ヘッダー */}
            <div className="notes-modal-header">
              <button
                onClick={() => setModalOpen(false)}
                className="notes-modal-close"
                aria-label="閉じる"
              >
                <X size={18} />
              </button>
              <span className="font-bold text-[15px]">ノートを作成</span>
              <div style={{ width: 32 }} />
            </div>

            {/* 入力エリア */}
            <div className="notes-modal-body">
              <div className="flex items-start gap-3">
                <Avatar
                  src={meProfile?.avatarUrl || session?.user?.image}
                  name={meProfile?.displayName || session?.user?.name}
                  size={40}
                />
                <div className="flex-1">
                  <textarea
                    value={text}
                    onChange={(e) => setText(e.target.value.slice(0, MAX_LEN))}
                    placeholder="今なにしてる？(60文字まで)"
                    rows={3}
                    autoFocus
                    className="notes-modal-textarea"
                  />
                  <div className="flex items-center justify-between mt-2">
                    <span className={`text-xs tabular-nums ${text.length > MAX_LEN * 0.8 ? "text-orange-400" : "text-muted"}`}>
                      {text.length}/{MAX_LEN}
                    </span>
                    {/* 公開範囲 */}
                    <div className="flex items-center gap-1.5">
                      {(["followers","close"] as const).map((v) => (
                        <button
                          key={v}
                          type="button"
                          onClick={() => setVisibility(v)}
                          className={`inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full border transition-colors
                            ${visibility === v
                              ? "border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10"
                              : "border-app text-muted hover:text-primary"}`}
                        >
                          {v === "followers" ? <><UsersRound size={10} /> フォロワー</> : "親しい友達"}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* GIF / 曲を追加 */}
                  <div className="flex items-center gap-1.5 mt-3">
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => { setShowGif(!showGif); setShowMusic(false); }}
                        className={`inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full border transition-colors
                          ${gifUrl ? "border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10" : "border-app text-muted hover:text-primary"}`}
                      >
                        <ImageIcon size={12} /> GIF{gifUrl ? " ✓" : ""}
                      </button>
                      {showGif && (
                        <GifPicker
                          onSelect={(g) => { setGifUrl(g.url); setShowGif(false); }}
                          onClose={() => setShowGif(false)}
                        />
                      )}
                    </div>
                    <div className="relative">
                      <button
                        type="button"
                        onClick={() => { setShowMusic(!showMusic); setShowGif(false); }}
                        className={`inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full border transition-colors
                          ${songId ? "border-[var(--accent)] text-[var(--accent)] bg-[var(--accent)]/10" : "border-app text-muted hover:text-primary"}`}
                      >
                        <Music size={12} /> 曲{songId ? " ✓" : ""}
                      </button>
                    </div>
                  </div>

                  {/* 選んだ GIF のプレビュー */}
                  {gifUrl && isAllowedPostImageUrl(gifUrl) && (
                    <div className="relative mt-2 inline-block">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={gifUrl} alt="選択したGIF" className="w-24 h-24 object-cover rounded-lg border border-app" />
                      <button
                        type="button"
                        onClick={() => setGifUrl(null)}
                        className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/70 text-white flex items-center justify-center"
                        aria-label="GIFを外す"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  )}

                  {/* 選んだ曲 */}
                  {songId && selectedSong && (
                    <div className="mt-2 inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full bg-[var(--accent)]/10 text-[var(--accent)] border border-[var(--accent)]/30">
                      <Music size={12} />
                      <span className="font-bold">{selectedSong.title}</span>
                      <span className="text-muted">- {getMusicArtist(selectedSong.artist).name}</span>
                      <button
                        type="button"
                        onClick={() => setSongId(null)}
                        className="hover:text-primary"
                        aria-label="曲を外す"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  )}

                  {/* 曲ピッカー */}
                  {showMusic && (
                    <div className="mt-2 border border-app rounded-xl overflow-hidden">
                      <input
                        value={musicQuery}
                        onChange={(e) => setMusicQuery(e.target.value)}
                        placeholder="曲名・アーティスト名で検索"
                        className="w-full bg-transparent outline-none text-sm text-primary placeholder:text-muted px-3 py-2 border-b border-app"
                      />
                      <div className="max-h-44 overflow-y-auto">
                        {musicResults.length === 0 ? (
                          <p className="text-sm text-muted text-center py-4">見つかりませんでした</p>
                        ) : (
                          musicResults.map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() => { setSongId(s.id); setShowMusic(false); }}
                              className="w-full text-left px-3 py-2 hover:bg-tertiary flex items-center gap-2"
                            >
                              <Music size={13} className="text-muted shrink-0" />
                              <span className="text-sm text-primary truncate">{s.title}</span>
                              <span className="text-xs text-muted truncate ml-auto">{getMusicArtist(s.artist).name}</span>
                            </button>
                          ))
                        )}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* フッター */}
            <div className="notes-modal-footer">
              {myNote && (
                <button
                  onClick={remove}
                  disabled={busy}
                  className="btn-ghost text-sm text-red-400 hover:bg-red-400/10 flex items-center gap-1.5"
                >
                  <Trash2 size={15} /> 削除
                </button>
              )}
              <button
                onClick={post}
                disabled={busy || !text.trim()}
                className="x-post-btn ml-auto"
              >
                <Send size={14} /> {myNote ? "更新" : "シェア"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
