// トーナメントのエクスポート／インポート（C班）。作成者のみ表示する。
// エクスポート: GET /api/tournaments/[id]/export を JSON ファイルとして保存する。
// インポート: JSON ファイルを選択し、内容を検証してから
// POST /api/tournaments/import へ送り、新規トーナメントとして復元する
// （進行中のものを上書きしない）。
"use client";
import { useRef, useState } from "react";
import { Download, Upload } from "lucide-react";
import {
  parseTournamentImport,
  tournamentExportUrl,
  tournamentImportUrl,
} from "@/lib/tournamentTypes";

function toast(text: string) {
  window.dispatchEvent(new CustomEvent("app:toast", { detail: { text, kind: "discord" } }));
}

export default function TournamentExportImport({
  tournamentId,
  tournamentTitle,
  isCreator,
  onImported,
}: {
  tournamentId: string;
  tournamentTitle: string;
  isCreator: boolean;
  onImported?: (tournamentId: string) => void;
}) {
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // 作成者以外には出さない（API 側でも権限チェックする）。
  if (!isCreator) return null;

  const doExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await fetch(tournamentExportUrl(tournamentId));
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        toast(data.error || "エクスポートできませんでした");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `tournament-${tournamentId}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast("エクスポートしました");
    } catch {
      toast("エクスポートできませんでした");
    } finally {
      setExporting(false);
    }
  };

  const onFileChange = async (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    setImportError(null);
    setImporting(true);
    try {
      const text = await file.text();
      let raw: unknown;
      try {
        raw = JSON.parse(text);
      } catch {
        setImportError("JSON の形式が正しくありません");
        return;
      }
      const parsed = parseTournamentImport(raw);
      if (!parsed.ok || !parsed.data) {
        setImportError(parsed.error || "インポートできませんでした");
        return;
      }
      const res = await fetch(tournamentImportUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setImportError(data.error || "インポートできませんでした");
        return;
      }
      const newId = typeof data.id === "string" ? data.id : (typeof data.tournament?.id === "string" ? data.tournament.id : null);
      toast("インポートしました");
      if (newId) onImported?.(newId);
    } catch {
      setImportError("インポートできませんでした");
    } finally {
      setImporting(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={doExport}
        disabled={exporting}
        className="inline-flex items-center gap-1.5 rounded-full border border-app bg-secondary px-3 py-2 text-sm text-primary hover:bg-tertiary transition-colors disabled:opacity-50"
      >
        <Download size={15} />
        {exporting ? "保存中…" : "エクスポート"}
      </button>
      <button
        type="button"
        onClick={() => fileRef.current?.click()}
        disabled={importing}
        className="inline-flex items-center gap-1.5 rounded-full border border-app bg-secondary px-3 py-2 text-sm text-primary hover:bg-tertiary transition-colors disabled:opacity-50"
      >
        <Upload size={15} />
        {importing ? "復元中…" : "インポート"}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => onFileChange(e.target.files)}
      />
      {importError && <span className="text-sm text-red-400">{importError}</span>}
      <span className="sr-only">{tournamentTitle}</span>
    </div>
  );
}
