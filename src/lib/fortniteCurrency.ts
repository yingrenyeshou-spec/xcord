// フォートナイトのゲーム内通貨「Vコイン」。
// リアルマネーの課金は絶対に作らない。Vコインは試合・クエスト・
// バトルパスで稼ぐゲーム内通貨のみ（addVCoins はゲーム内報酬の付与用）。
// D班（バトルパス）も同じ契約でこのモジュールを import する。

const STORAGE_KEY = "xcord:fortnite:currency";

function save(balance: number): void {
try {
if (typeof localStorage === "undefined") return;
localStorage.setItem(STORAGE_KEY, JSON.stringify({ balance}));
} catch {
// 保存失敗時は無視（残高はメモリ上の値として扱う）。
}
}

/** 現在の Vコイン残高。未保存時は 0。負数は 0 に丸める。 */
export function getVCoinBalance(): number {
try {
if (typeof localStorage === "undefined") return 0;
const raw = localStorage.getItem(STORAGE_KEY);
if (!raw) return 0;
const parsed = JSON.parse(raw) as { balance?: unknown};
const n = typeof parsed?.balance === "number"? parsed.balance: 0;
if (!Number.isFinite(n) || n <= 0) return 0;
return Math.floor(n);
} catch {
return 0;
}
}

/** Vコインを加算して新しい残高を返す。amount <= 0 なら何もしない。 */
export function addVCoins(amount: number): number {
if (!Number.isFinite(amount) || amount <= 0) return getVCoinBalance();
const next = getVCoinBalance() + Math.floor(amount);
save(next);
return next;
}

/** Vコインを消費する。残高不足なら false を返して引かない。成功時は引いて true。 */
export function spendVCoins(amount: number): boolean {
if (!Number.isFinite(amount) || amount <= 0) return false;
const cost = Math.floor(amount);
const balance = getVCoinBalance();
if (balance < cost) return false;
save(balance - cost);
return true;
}
