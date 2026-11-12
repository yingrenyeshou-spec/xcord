// 伝言ゲームの発表スライドショー。StoryViewerModal 風の全画面モーダル。
// チェーンごとに「お題 → 絵 → 推測文 → 絵 …」を 1 ステップずつ並べる。
// サーバー駆動モード (isLocal=false): ホストの「次へ」が game:next を送り、
// 全員の表示が一緒に進む。あとから結果を見るモード (isLocal=true):
// 終了済みゲームの全チェーンをローカルでめくる。
"use client";
import { useEffect, useState } from "react";
import { X, ChevronLeft, ChevronRight, Eye } from "lucide-react";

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

function stepLabel(step: StepView): string {
  if (step.stepIndex === 0) return "お題";
  return step.kind === "drawing" ? "絵" : "推測";
}

export default function GameRevealModal({
  chains,
  startIndex,
  isHost,
  isLocal,
  onNext,
  onFinish,
  onClose,
}: {
  chains: RevealChain[];
  startIndex: number;
  isHost: boolean;
  /** true: 終了済みゲームの閲覧。ローカルでチェーンをめくる。 */
  isLocal: boolean;
  /** サーバー駆動モードでホストが「次へ」を押したとき。 */
  onNext: () => void;
  /** 最後のチェーンでホストが「終了する」を押したとき。 */
  onFinish: () => void;
  onClose: () => void;
}) {
  const [index, setIndex] = useState(startIndex);
  useEffect(() => { setIndex(startIndex); }, [startIndex]);
  const chain = chains[index] ?? null;
  const isLast = index >= chains.length - 1;

  const goNext = () => {
    if (isLocal) {
      if (!isLast) setIndex((i) => i + 1);
    } else {
      onNext();
    }
  };

  return (
    <div className="fixed inset-0 bg-black/85 flex flex-col z-[70]" role="dialog" aria-label="伝言ゲームの発表">
      <div className="flex items-center gap-2 px-4 py-3 text-white">
        <Eye size={18} />
        <div className="font-bold flex-1 truncate">
          伝言ゲームの発表 {chains.length > 0 ? `(${index + 1} / ${chains.length})` : ""}
        </div>
        <button onClick={onClose} className="p-2 rounded hover:bg-white/10" title="閉じる" aria-label="閉じる">
          <X size={20} />
        </button>
      </div>
      {!chain ? (
        <div className="flex-1 flex items-center justify-center text-white/70 px-6 text-center">
          まだ発表できるチェーンがありません。
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-4 pb-6">
          <div className="max-w-xl mx-auto space-y-3">
            <div className="text-white/80 text-sm text-center">
              {chain.originName ? `${chain.originName}さんのお題から始まった伝言` : "伝言チェーン"}
            </div>
            {chain.steps.map((step) => (
              <div key={step.stepIndex} className="bg-white text-black rounded-xl p-4 shadow">
                <div className="text-xs text-gray-500 mb-1">
                  {stepLabel(step)} {step.authorName ? `· ${step.authorName}` : ""}
                </div>
                {step.missing ? (
                  <div className="text-gray-400 italic">
                    {step.missingReason === "離脱" ? "(離脱したため、この番はスキップされました)" : "(時間切れで未提出でした)"}
                  </div>
                ) : step.kind === "drawing" && step.imageUrl ? (
                  <img src={step.imageUrl} alt="描かれた絵" className="w-full rounded-lg border" />
                ) : (
                  <div className="text-lg break-words">{step.text}</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="flex items-center justify-center gap-3 px-4 py-4">
        <button
          onClick={() => { if (isLocal && index > 0) setIndex((i) => i - 1); }}
          disabled={!isLocal || index <= 0}
          className="px-3 py-2 rounded-lg bg-white/10 text-white disabled:opacity-30 flex items-center gap-1"
        >
          <ChevronLeft size={16} /> 前へ
        </button>
        {isLast ? (
          isLocal ? (
            <button onClick={onClose} className="px-4 py-2 rounded-lg bg-white text-black font-bold">閉じる</button>
          ) : isHost ? (
            <button onClick={onFinish} className="px-4 py-2 rounded-lg bg-white text-black font-bold">発表を終える</button>
          ) : (
            <span className="text-white/70 text-sm">ホストが発表を終えるのを待っています…</span>
          )
        ) : isLocal || isHost ? (
          <button onClick={goNext} className="px-4 py-2 rounded-lg bg-white text-black font-bold flex items-center gap-1">
            次のチェーン <ChevronRight size={16} />
          </button>
        ) : (
          <span className="text-white/70 text-sm">ホストが次のチェーンへ進めるのを待っています…</span>
        )}
      </div>
    </div>
  );
}
