// 伝言ゲームの発表 (アルバム風)。StoryViewerModal 風の全画面モーダル。
// チェーンごとに「お題 → 絵 → 推測文 → 絵 …」をアルバムのページとして並べる。
// サーバー駆動モード (isLocal=false): ホストの「次へ」が game:next を送り、
// 全員の表示が一緒に進む。あとから結果を見るモード (isLocal=true):
// 終了済みゲームの全チェーンをローカルでめくる。
"use client";
import { useEffect, useState } from "react";
import { X, ChevronLeft, ChevronRight, BookOpen, ArrowDown } from "lucide-react";
import Avatar from "@/components/Avatar";

type StepView = {
  stepIndex: number;
  kind: "prompt" | "drawing";
  authorId: string | null;
  authorName: string | null;
  text: string | null;
  imageUrl: string | null;
  missing: boolean;
  missingReason: "未提出" | "離脱" | null;
};

export type RevealChain = {
  chainId: string;
  position: number;
  originUserId: string;
  originName: string | null;
  steps: StepView[];
};

/** G-04 Score モードの順位表。サーバーが reveal ペイロードに入れる
 * チェーンごとのスコア (computeGarticScores: firstPrompt→lastGuess の
 * 類似度。rank は同点同順位)。ユーザー単位のスコアではない。 */
export type RevealScore = {
  chainId: string;
  position: number;
  score: number | null;
  rank: number | null;
  firstPrompt?: string | null;
  lastGuess?: string | null;
};

function stepLabel(step: StepView): string {
  if (step.stepIndex === 0) return "お題";
  return step.kind === "drawing" ? "絵" : "推測";
}

// 196V: 伝言度。最初のお題と最後の推測文の似ている度合い
// (空白を除いた正規化レーベンシュタイン距離)。最後が絵だけのチェーン
// (2人の場合など) では表示しない。
function textSimilarity(a: string, b: string): number {
  const s = a.replace(/\s+/g, "");
  const t = b.replace(/\s+/g, "");
  if (s === t) return 1;
  if (s.length === 0 || t.length === 0) return 0;
  const dp: number[] = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= t.length; j++) {
      const cur = dp[j];
      dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (s[i - 1] === t[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return 1 - dp[t.length] / Math.max(s.length, t.length);
}

function telephoneScoreOf(chain: RevealChain): { score: number; label: string } | null {
  const first = chain.steps.find((s) => s.stepIndex === 0)?.text ?? null;
  const textSteps = chain.steps.filter((s) => s.kind === "prompt" && s.stepIndex >= 2 && s.text);
  const last = textSteps.length > 0 ? textSteps[textSteps.length - 1].text : null;
  if (!first || !last) return null;
  const score = Math.round(textSimilarity(first, last) * 100);
  const label = score >= 85 ? "ほぼ完璧！伝言成功🎉" : score >= 60 ? "だいたい伝わった！" : score >= 35 ? "かなりズレた…" : "全然別物😂";
  return { score, label };
}

export default function GameRevealModal({
  chains,
  startIndex,
  isHost,
  isLocal,
  mode,
  scores,
  isSecret,
  onNext,
  onFinish,
  onClose,
}: {
  chains: RevealChain[];
  startIndex: number;
  isHost: boolean;
  /** true: 終了済みゲームの閲覧。ローカルでチェーンをめくる。 */
  isLocal: boolean;
  /** G-04: モード ("score" のときだけスコア表を出す)。 */
  mode?: string;
  /** G-04: Score モードの順位表。無ければ表示しない。 */
  scores?: RevealScore[];
  /** G-06: Secret モードのとき作者名を伏せる。 */
  isSecret?: boolean;
  /** サーバー駆動モードでホストが「次へ」を押したとき。 */
  onNext: () => void;
  /** 最後のチェーンでホストが「終了する」を押したとき。 */
  onFinish: () => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(startIndex);
  // 2026-11-20 日次スイープ #12: サーバー駆動モードでのローカル見返し位置。
  // null = 共有の index に追従する。ホスト以外でも「前へ」で前のアルバムを
  // 見返せる (共有 index は変えない)。ホストが進めると追従に戻る。
  const [viewIndex, setViewIndex] = useState<number | null>(null);
  useEffect(() => { setIndex(startIndex); setViewIndex(null); }, [startIndex]);
  const shown = viewIndex ?? index;
  const chain = chains[shown] ?? null;
  const isLast = index >= chains.length - 1;
  // 196V: 今のチェーンの伝言度 (最初のお題と最後の推測文の一致度)。
  const telephone = chain ? telephoneScoreOf(chain) : null;
  // G-04: Score モード + サーバーからスコアが来たときだけ順位表を出す。
  // スコア付きのチェーンだけを rank 順 (同点は同順位のまま) に並べる。
  const scoredRows = mode === "score" && Array.isArray(scores)
    ? scores.filter((s) => s.score !== null && s.rank !== null)
    : [];
  const showScores = scoredRows.length > 0;
  const sortedScores = showScores ? [...scoredRows].sort((a, b) => (a.rank as number) - (b.rank as number)) : [];

  const goNext = () => {
    if (isLocal) {
      if (!isLast) setIndex((i) => i + 1);
    } else {
      onNext();
    }
  };

  return (
    <div className="fixed inset-0 z-[70] game-shell flex flex-col" role="dialog" aria-label="伝言ゲームの発表">
      {/* ヘッダー */}
      <div className="flex items-center gap-3 px-4 py-3 text-white shrink-0">
        <span className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0" style={{ background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}>
          <BookOpen size={18} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="font-black leading-tight">伝言アルバム</div>
          <div className="text-white/60 text-xs">
            {chains.length > 0 ? `アルバム ${shown + 1} / ${chains.length}${viewIndex !== null ? " · 見返し中" : ""}` : "まだ発表できるチェーンがありません"}
          </div>
        </div>
        {/* チェーンのドット */}
        {chains.length > 1 && (
          <div className="hidden sm:flex items-center gap-1.5">
            {chains.map((c, i) => (
              <span key={c.chainId} className={`h-2 rounded-full transition-all ${i === shown ? "w-6 bg-[#ffd60a]" : "w-2 bg-white/30"}`} />
            ))}
          </div>
        )}
        <button onClick={onClose} className="p-2 rounded-full bg-white/10 hover:bg-white/20 transition-colors" title="閉じる" aria-label="閉じる">
          <X size={20} />
        </button>
      </div>

      {!chain ? (
        <div className="flex-1 flex items-center justify-center text-white/70 px-6 text-center">
          まだ発表できるチェーンがありません。
        </div>
      ) : (
        <div key={chain.chainId} className="flex-1 overflow-y-auto px-4 pb-6">
          <div className="max-w-xl mx-auto">
            {/* アルバムの表紙 */}
            <div className="game-pop text-center mb-4">
              <div className="inline-flex items-center gap-2 px-4 py-2 rounded-full text-sm font-black text-white shadow-lg" style={{ background: "linear-gradient(135deg,#7c5cff,#ff5c8a)" }}>
                📖 {isSecret ? "ひみつの伝言" : chain.originName ? `${chain.originName}さんの伝言` : "伝言チェーン"}
              </div>
              <p className="text-white/60 text-xs mt-2">お題がどう変わっていったか見てみよう</p>
              {telephone && (
                <div className="mt-2">
                  <span className="inline-block px-3 py-1.5 rounded-full bg-white/15 text-white text-xs font-black">
                    伝言度 {telephone.score}% · {telephone.label}
                  </span>
                </div>
              )}
            </div>

            {/* G-04: Score モードの順位表 (サーバーからスコアが来たときだけ)。
                チェーンごとの伝言度スコア (最初のお題→最後の推測の一致度)。 */}
            {showScores && (
              <div className="game-pop rounded-3xl bg-white p-4 mb-4">
                <div className="font-black text-sm text-gray-800 mb-2 text-center">🏆 スコア順位 (伝言度)</div>
                <ol className="space-y-1">
                  {sortedScores.map((s) => (
                    <li key={s.chainId} className="flex items-center gap-2 text-sm font-bold text-gray-700">
                      <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-black shrink-0 ${s.rank === 1 ? "bg-amber-400 text-white" : s.rank === 2 ? "bg-gray-300 text-gray-700" : s.rank === 3 ? "bg-amber-600/70 text-white" : "bg-gray-100 text-gray-500"}`}>
                        {s.rank}
                      </span>
                      <span className="flex-1 truncate">
                        チェーン {s.position + 1}
                        {s.firstPrompt && s.lastGuess && (
                          <span className="font-normal text-gray-400"> 「{s.firstPrompt}」→「{s.lastGuess}」</span>
                        )}
                      </span>
                      <span className="tabular-nums shrink-0">{s.score}点</span>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {/* ページ */}
            <div className="space-y-0">
              {chain.steps.map((step, i) => (
                <div key={step.stepIndex} className="flex flex-col items-center">
                  <div
                    className="game-album-page game-pop w-full rounded-3xl p-4 sm:p-5"
                    style={{
                      background: step.kind === "drawing" ? "#ffffff" : i === 0 ? "#fff3c4" : "#f4f2ff",
                      animationDelay: `${i * 90}ms`,
                    }}
                  >
                    <div className="flex items-center gap-2 mb-2">
                      <span className={`text-[11px] font-black px-2 py-0.5 rounded-full ${step.kind === "drawing" ? "bg-[#7c5cff] text-white" : "bg-black/10 text-gray-700"}`}>
                        {step.stepIndex === 0 ? "はじまりのお題" : stepLabel(step)}
                      </span>
                      {/* G-06 Secret モードでは作者名を伏せる。 */}
                      {!isSecret && step.authorName && (
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-600 min-w-0">
                          <Avatar src={null} name={step.authorName} size={18} />
                          <span className="truncate">{step.authorName}</span>
                        </span>
                      )}
                      {isSecret && (
                        <span className="inline-flex items-center gap-1.5 text-xs font-bold text-gray-400 min-w-0">
                          <span className="truncate">？？？</span>
                        </span>
                      )}
                    </div>
                    {step.missing ? (
                      <div className="text-gray-400 italic text-sm py-2">
                        {step.missingReason === "離脱" ? "(離脱したため、この番はスキップされました)" : "(時間切れで未提出でした)"}
                      </div>
                    ) : step.kind === "drawing" && step.imageUrl ? (
                      <>
                        <img src={step.imageUrl} alt="描かれた絵" className="w-full rounded-2xl border border-black/10 bg-white" />
                        {/* G-03: 絵を PNG として保存する (imageUrl からのダウンロード)。 */}
                        <div className="text-right mt-2">
                          <a
                            href={step.imageUrl}
                            download={`gartic-${chain.chainId}-step${step.stepIndex}.png`}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-block px-3 py-1.5 rounded-full bg-gray-100 hover:bg-gray-200 text-gray-700 text-xs font-black"
                          >
                            画像として保存 (PNG)
                          </a>
                        </div>
                      </>
                    ) : (
                      <div className="text-xl font-black break-words text-gray-900 leading-snug">{step.text}</div>
                    )}
                  </div>
                  {i < chain.steps.length - 1 && (
                    <div className="py-1 text-white/50" aria-hidden>
                      <ArrowDown size={20} />
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* おわり */}
            <div className="text-center mt-5">
              <span className="inline-block px-4 py-1.5 rounded-full bg-white/10 text-white/80 text-xs font-bold">
                {isLast ? "これで全部のアルバムをみました 🎉" : "つぎのアルバムへ"}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* フッター */}
      <div className="flex items-center justify-center gap-3 px-4 py-4 shrink-0">
        <button
          onClick={() => {
            // 2026-11-20 日次スイープ #12: サーバー駆動モードでも
            // ホスト以外が前のアルバムを見返せる (表示だけ戻る)。
            if (isLocal) { if (index > 0) setIndex((i) => i - 1); }
            else if (shown > 0) setViewIndex(shown - 1);
          }}
          disabled={isLocal ? index <= 0 : shown <= 0}
          className="px-3 py-2.5 rounded-2xl bg-white/10 text-white disabled:opacity-30 flex items-center gap-1 font-bold"
        >
          <ChevronLeft size={16} /> 前へ
        </button>
        {/* 2026-11-20 日次スイープ #12: 見返し中は表示だけ進めるボタン。
            共有の発表には影響しない。追いついたら追従に戻る。 */}
        {!isLocal && viewIndex !== null && viewIndex < index ? (
          <button
            onClick={() => {
              const next = viewIndex + 1;
              setViewIndex(next >= index ? null : next);
            }}
            className="game-btn-primary px-5 py-2.5 rounded-2xl font-black flex items-center gap-1"
          >
            表示を進める <ChevronRight size={16} />
          </button>
        ) : isLast ? (
          isLocal ? (
            <button onClick={onClose} className="game-btn-primary px-5 py-2.5 rounded-2xl font-black">閉じる</button>
          ) : isHost ? (
            <button onClick={onFinish} className="game-btn-primary px-5 py-2.5 rounded-2xl font-black">発表を終える</button>
          ) : (
            <span className="text-white/70 text-sm">ホストが発表を終えるのを待っています…</span>
          )
        ) : isLocal || isHost ? (
          <button onClick={goNext} className="game-btn-primary px-5 py-2.5 rounded-2xl font-black flex items-center gap-1">
            次のアルバム <ChevronRight size={16} />
          </button>
        ) : (
          <span className="text-white/70 text-sm">ホストが次のアルバムへ進めるのを待っています…</span>
        )}
      </div>
    </div>
  );
}
