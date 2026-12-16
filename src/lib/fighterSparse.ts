// オンラインスナップショットの疎化 (2026-12-17)。
// サーバー (server.js の fighterSparseBroadcastState) は、ファイターの
// フィールドのうち createFighter の初期値と等しいものを省いて送る
// (1対1で約17.9KB → 約3.4KB、30Hzで約540KB/秒 → 約100KB/秒)。
// 受信側はここで createFighter の初期値に重ねて元の形に戻す。
// server.js 側の符号化とこの復元は対になるため、片方だけ変えないこと。
// 対応できるクライアントだけが fighter:sparse-capable を送り、サーバーは
// そのソケットにだけ疎化した状態を送る (旧クライアントには従来通り全状態)。
import type { FighterState, MatchState } from "@/lib/fighterEngine";
import type { CharacterId } from "@/lib/fighterCharacters";

/** 省略せず必ず送るフィールド (復元時の createFighter 呼び出しと表示に必要)。
 * server.js の FIGHTER_SPARSE_KEEP と同一にすること。 */
export const FIGHTER_SPARSE_KEEP = new Set([
  "id", "name", "charId", "x", "y", "facing", "stocks", "hp", "team", "w", "h",
]);

type CreateFighterFn = (
  id: number, name: string, spawn: { x: number; y: number }, facing: 1 | -1,
  stocks?: number, charId?: CharacterId, staminaHp?: number, team?: number,
) => FighterState;

/** 疎化されたファイター1人を初期値に重ねて戻す。
 * createFighter は y = spawn.y - h で作るため、spawn.y には y + h を渡す。
 * hp は体力制の残量そのものなので、初期値 (staminaHp) ではなく
 * 送られてきた値をそのまま使う (KEEP に入っているため必ず届く)。 */
export function restoreSparseFighter(
  sparse: Partial<FighterState> & Record<string, unknown>,
  createFighter: CreateFighterFn,
): FighterState {
  const base = createFighter(
    typeof sparse.id === "number" ? sparse.id : 0,
    typeof sparse.name === "string" ? sparse.name : "",
    {
      x: typeof sparse.x === "number" ? sparse.x : 0,
      y: (typeof sparse.y === "number" ? sparse.y : 0) + (typeof sparse.h === "number" ? sparse.h : 0),
    },
    sparse.facing === -1 ? -1 : 1,
    typeof sparse.stocks === "number" ? sparse.stocks : 3,
    (typeof sparse.charId === "string" ? sparse.charId : "mario") as CharacterId,
    0,
    typeof sparse.team === "number" ? sparse.team : -1,
  );
  return { ...base, ...(sparse as Partial<FighterState>) } as FighterState;
}

/** 疎化された試合状態を元の形に戻す (fighters 以外はそのまま)。 */
export function restoreSparseState(state: MatchState, createFighter: CreateFighterFn): MatchState {
  if (!state || !Array.isArray(state.fighters)) return state;
  return {
    ...state,
    fighters: state.fighters.map((f) =>
      restoreSparseFighter(f as Partial<FighterState> & Record<string, unknown>, createFighter)),
  };
}

/** 符号化 (テストと計測用。本番の符号化は server.js 側の同一ロジック)。
 * template は createFighter(0, "", {x:0,y:0}, 1, 3, charId, 0, -1)。 */
export function sparseEncodeFighter(
  fighter: FighterState & Record<string, unknown>,
  template: FighterState & Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(fighter)) {
    const value = fighter[key];
    if (FIGHTER_SPARSE_KEEP.has(key)) { out[key] = value; continue; }
    if (value === template[key]) continue;
    if (Array.isArray(value) && Array.isArray(template[key]) &&
        value.length === 0 && (template[key] as unknown[]).length === 0) continue;
    out[key] = value;
  }
  return out;
}
