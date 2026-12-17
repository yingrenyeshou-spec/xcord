// 同じ操作に割り当てたキーのまとまり
const GROUPS = [
  ["ArrowLeft", "KeyA"],
  ["ArrowRight", "KeyD"],
  ["ArrowUp", "KeyW", "Space"],
  ["ArrowDown", "KeyS"],
  ["KeyX", "ShiftLeft", "ShiftRight"],
];

/** 離したキーと同じ操作のキーが、まだ押されているか */
export function stillHeld(held: ReadonlySet<string>, released: string): boolean {
  return GROUPS.some((g) => g.includes(released) && g.some((k) => held.has(k)));
}
