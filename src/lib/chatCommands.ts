// チャット入力で使える "/" ショートカットコマンド。
// Discordクライアントの組み込みテキストショートカット(/shrug 等)や、
// Discordサーバーでよく使われるBotのミニゲーム系コマンド(サイコロ・じゃんけん・8ボール)を参考にした軽量版。
// サーバーとの通信は不要で、送信直前にクライアント側でテキストへ変換するだけの仕組み。

export type ChatCommandMeta = {
  command: string; // "/roll" のようなコマンド本体(補完候補の挿入にも使う)
  usage: string; // ヘルプ・補完候補に表示する使い方
  description: string; // ヘルプ・補完候補に表示する説明
};

// メンション/絵文字補完と同じUIで "/" コマンドの入力補助にも使うため、一覧をエクスポートしておく
export const CHAT_COMMANDS: ChatCommandMeta[] = [
  { command: "/shrug", usage: "/shrug", description: "¯\\_(ツ)_/¯ を挿入" },
  { command: "/tableflip", usage: "/tableflip", description: "(╯°□°)╯︵ ┻━┻ を挿入" },
  { command: "/unflip", usage: "/unflip", description: "┬─┬ ノ( ゜-゜ノ) を挿入" },
  { command: "/roll", usage: "/roll [NdM]", description: "サイコロを振る(例: /roll 2d6)" },
  { command: "/coinflip", usage: "/coinflip", description: "コインを投げる" },
  { command: "/rps", usage: "/rps ぐー|チョキ|ぱー", description: "Botとじゃんけん対決" },
  { command: "/8ball", usage: "/8ball <質問>", description: "運命の8ボールに占ってもらう" },
];

const TEXT_MACROS: Record<string, string> = {
  "/shrug": "¯\\_(ツ)_/¯",
  "/tableflip": "(╯°□°)╯︵ ┻━┻",
  "/unflip": "┬─┬ ノ( ゜-゜ノ)",
};

type Hand = { key: string; label: string; beats: string };
const HANDS: Hand[] = [
  { key: "ぐー", label: "✊ぐー", beats: "チョキ" },
  { key: "チョキ", label: "✌️チョキ", beats: "ぱー" },
  { key: "ぱー", label: "🖐️ぱー", beats: "ぐー" },
];
const HAND_ALIASES: Record<string, string> = {
  "ぐー": "ぐー", "グー": "ぐー", "ぐ": "ぐー", "rock": "ぐー",
  "チョキ": "チョキ", "ちょき": "チョキ", "scissors": "チョキ",
  "ぱー": "ぱー", "パー": "ぱー", "ぱ": "ぱー", "paper": "ぱー",
};

const EIGHT_BALL_ANSWERS = [
  "きっとうまくいく", "可能性は高い", "間違いない", "そう思う",
  "今はなんとも言えない", "もう一度聞いてみて", "今は答えられない",
  "あまり期待しない方がいい", "やめておいた方がいい", "絶対に無理",
];

function rollDice(count: number, sides: number) {
  return Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
}

/**
 * メッセージ送信直前に呼び出す。
 * コマンドとして認識できれば変換後の本文を、認識できなければ null を返す
 * (null の場合は呼び出し側で元のテキストをそのまま送信する)。
 */
export function runChatCommand(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return null;

  // /shrug /tableflip /unflip: 単体、または後ろに文章が続く場合は先頭のコマンド部分だけ展開する
  for (const [cmd, macro] of Object.entries(TEXT_MACROS)) {
    if (trimmed === cmd) return macro;
    if (trimmed.startsWith(`${cmd} `)) {
      const rest = trimmed.slice(cmd.length + 1).trim();
      return rest ? `${macro} ${rest}` : macro;
    }
  }

  const rollMatch = trimmed.match(/^\/roll(?:\s+(\d*)d(\d+))?\s*$/i);
  if (rollMatch) {
    const count = Math.min(Math.max(parseInt(rollMatch[1] || "1", 10) || 1, 1), 20);
    const sides = Math.min(Math.max(parseInt(rollMatch[2] || "6", 10) || 6, 2), 1000);
    const rolls = rollDice(count, sides);
    const sum = rolls.reduce((a, b) => a + b, 0);
    const detail = count > 1 ? ` (${rolls.join(" + ")})` : "";
    return `🎲 ${count}d${sides} → ${sum}${detail}`;
  }

  if (/^\/coinflip\s*$/i.test(trimmed)) {
    return `🪙 コイントス → ${Math.random() < 0.5 ? "表" : "裏"}`;
  }

  const rpsMatch = trimmed.match(/^\/rps\s+(\S+)\s*$/i);
  if (rpsMatch) {
    const userHand = HAND_ALIASES[rpsMatch[1]];
    if (!userHand) return "🎮 使い方: /rps ぐー|チョキ|ぱー";
    const botHand = HANDS[Math.floor(Math.random() * HANDS.length)];
    const you = HANDS.find((h) => h.key === userHand)!;
    let result: string;
    if (you.key === botHand.key) result = "あいこ";
    else if (you.beats === botHand.key) result = "あなたの勝ち🎉";
    else result = "あなたの負け…";
    return `🎮 じゃんけん: あなた${you.label} / Bot${botHand.label} → ${result}`;
  }

  const eightBallMatch = trimmed.match(/^\/8ball\s*(.*)$/i);
  if (eightBallMatch) {
    const question = eightBallMatch[1]?.trim();
    const answer = EIGHT_BALL_ANSWERS[Math.floor(Math.random() * EIGHT_BALL_ANSWERS.length)];
    return question ? `🎱 「${question}」→ ${answer}` : `🎱 ${answer}`;
  }

  return null;
}
