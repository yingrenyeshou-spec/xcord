"use client";

// N-06: gg sans を base64 経由で FontFace API に登録するだけの常駐コンポーネント。
// 描画はしない。ルートレイアウトで <Providers> 内に置く。
import { useEffect } from "react";
import { loadGgSansFonts } from "@/lib/ggSansFontLoader";

export default function GgSansFontLoader() {
  useEffect(() => {
    loadGgSansFonts();
  }, []);
  return null;
}
