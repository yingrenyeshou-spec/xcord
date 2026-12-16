// フォートナイトのマップ表示（2026-11-26 世界・見た目・UI改善 Team C）。
// ミニマップ（改善版）と全体マップモーダル。描画はすべて
// src/lib/fortniteMap.ts の drawFortniteMap に委譲する（ここに描画計算は置かない）。
// 全体マップを開いている間、親は onOpenChange でそれを知ってゲーム操作
// （移動・攻撃・視点）のキー入力を止めること（統合パッチ参照）。
"use client";
import { useEffect, useRef } from "react";
import type { GameState, StormState, Vec3, World } from "@/lib/fortniteTypes";
import { drawFortniteMap, isMapCloseCode, mapClickToWorld } from "@/lib/fortniteMap";

/** 親（FortniteGame.tsx）から渡すマップ表示用のデータ。hud + state.world から作る。 */
export interface FortniteMapData {
  world: World | null;
  playerPos: Vec3;
  /** プレイヤーの向き yaw（ラジアン。hud.yaw）。 */
  yaw: number;
  stormCenter: Vec3;
  stormRadius: number;
  stormTargetCenter: Vec3;
  stormTargetRadius: number;
  stormState: StormState;
  stormEnabled: boolean;
  botDots: { x: number; z: number; alive: boolean; ally: boolean }[];
  rebootVans: { x: number; z: number; ready: boolean }[];
  marker: { x: number; z: number; danger: boolean } | null;
  /**
   * バスの現在位置（2330-map #11）。バス搭乗中にだけ親が渡す。
   * 未指定なら全体マップにバス経路線を描かない。FortniteGame.tsx
   * から渡されるまでは未指定のまま（配線は次ラウンド送り）。
   */
  busPos?: { x: number; z: number } | null;
}

export interface FortniteMapOverlayProps {
  data: FortniteMapData;
  /** 全体マップが開いているか。 */
  open: boolean;
  /** 開閉の変更。親はこれで fullMapOpen の state を更新する。 */
  onOpenChange: (open: boolean) => void;
  /** ミニマップの一辺（px）。既定 200（従来の 160 より大きくする）。 */
  minimapSize?: number;
  /**
   * ミニマップを表示するか（既定 true）。false でも全体マップは開ける
   * （表示条件を分離する。以前はミニマップOFFで全体マップも出なかった）。
   */
  showMinimap?: boolean;
  /** 設定済みのマップキーのコード一覧（主＋副）。閉じる操作に使う。 */
  mapKeyCodes?: string[];
  /** マップキーの表示名（ボタン・案内用。既定 "M"）。 */
  mapKeyLabel?: string;
  /** 全体マップのクリック／タップで着地点ピンを置く（ワールド座標）。 */
  onPlacePin?: (x: number, z: number) => void;
}

const MINIMAP_DEFAULT = 200;
const FULLMAP_SIZE = 640;

export default function FortniteMapOverlay({
  data,
  open,
  onOpenChange,
  minimapSize = MINIMAP_DEFAULT,
  showMinimap = true,
  mapKeyCodes = ["KeyM"],
  mapKeyLabel = "M",
  onPlacePin,
}: FortniteMapOverlayProps) {
  const minimapRef = useRef<HTMLCanvasElement | null>(null);
  const fullmapRef = useRef<HTMLCanvasElement | null>(null);

  // ミニマップ描画。data が変わるたび（＝HUD 更新のたび）に描き直す。
  useEffect(() => {
    if (!showMinimap) return;
    const canvas = minimapRef.current;
    if (!canvas) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    drawFortniteMap(g, {
      size: minimapSize,
      world: data.world,
      player: data.playerPos,
      yaw: data.yaw,
      storm: {
        enabled: data.stormEnabled,
        center: data.stormCenter,
        radius: data.stormRadius,
        targetCenter: data.stormTargetCenter,
        targetRadius: data.stormTargetRadius,
        phaseIndex: 0,
        timer: 0,
        state: data.stormState,
        surgeTimer: 0,
        surgeThreshold: 50,
      } satisfies GameState["storm"],
      bots: data.botDots,
      rebootVans: data.rebootVans,
      marker: data.marker,
      showLabels: false,
      showTerrain: true,
    });
  }, [data, minimapSize, showMinimap]);

  // 全体マップ描画（開いているときだけ）。
  useEffect(() => {
    if (!open) return;
    const canvas = fullmapRef.current;
    if (!canvas) return;
    const g = canvas.getContext("2d");
    if (!g) return;
    drawFortniteMap(g, {
      size: FULLMAP_SIZE,
      world: data.world,
      player: data.playerPos,
      yaw: data.yaw,
      storm: {
        enabled: data.stormEnabled,
        center: data.stormCenter,
        radius: data.stormRadius,
        targetCenter: data.stormTargetCenter,
        targetRadius: data.stormTargetRadius,
        phaseIndex: 0,
        timer: 0,
        state: data.stormState,
        surgeTimer: 0,
        surgeThreshold: 50,
      } satisfies GameState["storm"],
      bots: data.botDots,
      rebootVans: data.rebootVans,
      marker: data.marker,
      showLabels: true,
      showTerrain: true,
      // バス経路（2330-map #11）。busPos が渡されたとき＝バス搭乗中のみ。
      // 経路の両端は world.busFrom / busTo から取る。
      bus:
        data.busPos && data.world
          ? { from: data.world.busFrom, to: data.world.busTo, pos: data.busPos }
          : null,
    });
  }, [data, open]);

  // 全体マップが開いている間の Esc / 設定済みマップキーで閉じる。親のキー処理より先に
  // 止めるため capture で受ける。ここでは閉じるだけで、ゲーム側の
  // キー（移動・攻撃）は親が open を見て止める（統合パッチ参照）。
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (isMapCloseCode(e.code, mapKeyCodes)) {
        e.preventDefault();
        e.stopPropagation();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onOpenChange, mapKeyCodes]);

  return (
    <>
      {/* ミニマップ（右下）。クリック／ボタンでも全体マップを開ける。
          showMinimap=false でも全体マップモーダルは下で描画される。 */}
      {showMinimap && (
      <div
        style={{
          position: "absolute",
          right: 12,
          bottom: 12,
          width: minimapSize,
          zIndex: 5,
          // HUD コンテナは pointerEvents: "none" のため、ミニマップの
          // クリック／ボタンだけ auto にする（統合時 2026-11-26）。
          pointerEvents: "auto",
        }}
      >
        <canvas
          ref={minimapRef}
          data-testid="fortnite-minimap"
          width={minimapSize}
          height={minimapSize}
          onClick={() => onOpenChange(true)}
          style={{
            display: "block",
            width: minimapSize,
            height: minimapSize,
            borderRadius: "50%",
            border: "2px solid rgba(255,255,255,0.5)",
            cursor: "pointer",
          }}
        />
        <button
          type="button"
          data-testid="fortnite-open-fullmap"
          onClick={() => onOpenChange(true)}
          style={{
            position: "absolute",
            right: 4,
            bottom: 4,
            background: "rgba(0,0,0,0.65)",
            color: "#fff",
            border: "1px solid rgba(255,255,255,0.5)",
            borderRadius: 8,
            padding: "3px 8px",
            fontSize: 11,
            fontWeight: 700,
            cursor: "pointer",
          }}
        >
          マップ [{mapKeyLabel}]
        </button>
      </div>
      )}

      {/* 全体マップモーダル */}
      {open && (
        <div
          data-testid="fortnite-fullmap"
          role="dialog"
          aria-label="全体マップ"
          style={{
            position: "absolute",
            inset: 0,
            background: "rgba(0,0,0,0.75)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "flex-start",
            gap: 12,
            zIndex: 20,
            overflowY: "auto",
            overscrollBehavior: "contain",
            touchAction: "pan-y",
            padding: "12px 8px",
            // HUD コンテナは pointerEvents: "none" のため、モーダルは auto にする
            // （統合時 2026-11-26：背景クリック／閉じるボタンを有効にする）。
            pointerEvents: "auto",
          }}
          onClick={() => onOpenChange(false)}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: 12,
              color: "#fff",
              fontSize: 18,
              fontWeight: 800,
              marginTop: "auto",
            }}
          >
            <span>全体マップ</span>
            <span style={{ fontSize: 12, fontWeight: 400, opacity: 0.8 }}>
              {mapKeyLabel}キー／Esc／閉じるボタンで閉じる・クリックでピン
            </span>
            <button
              type="button"
              data-testid="fortnite-close-fullmap"
              onClick={(e) => {
                e.stopPropagation();
                onOpenChange(false);
              }}
              style={{
                background: "rgba(255,255,255,0.2)",
                color: "#fff",
                border: "1px solid rgba(255,255,255,0.6)",
                borderRadius: 8,
                padding: "4px 12px",
                fontSize: 14,
                fontWeight: 700,
                cursor: "pointer",
              }}
            >
              閉じる ✕
            </button>
          </div>
          <canvas
            ref={fullmapRef}
            data-testid="fortnite-fullmap-canvas"
            width={FULLMAP_SIZE}
            height={FULLMAP_SIZE}
            onClick={(e) => {
              e.stopPropagation();
              if (!onPlacePin) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const w = mapClickToWorld(e.clientX, e.clientY, rect, FULLMAP_SIZE);
              onPlacePin(w.x, w.z);
            }}
            style={{
              display: "block",
              width: "min(640px, 88vw, 72vh)",
              height: "min(640px, 88vw, 72vh)",
              borderRadius: 12,
              border: "2px solid rgba(255,255,255,0.6)",
              background: "rgba(20,40,24,0.9)",
              cursor: onPlacePin ? "crosshair" : undefined,
            }}
          />
          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              justifyContent: "center",
              maxWidth: "94%",
              marginBottom: "auto",
              gap: 16,
              color: "#fff",
              fontSize: 12,
              background: "rgba(0,0,0,0.6)",
              borderRadius: 8,
              padding: "6px 12px",
            }}
          >
            <span>
              <span style={{ color: "#3b82f6" }}>▲</span> あなた（向き付き）
            </span>
            <span>
              <span style={{ color: "#22c55e" }}>●</span> 味方
            </span>
            <span>
              <span style={{ color: "#f59e0b" }}>◆</span> ランドマーク
            </span>
            <span>
              <span style={{ color: "#38bdf8" }}>┄</span> バス経路（搭乗中）
            </span>
            <span>グリッド A〜J・1〜10</span>
            <span>
              <span style={{ color: "#c026d3" }}>○</span> ストーム
            </span>
            <span>
              <span style={{ color: "#d8d2c4" }}>━</span> 壁
            </span>
            <span>
              <span style={{ color: "#ffffff" }}>○</span> 次のサークル
            </span>
            <span>
              <span style={{ color: "#4ade80" }}>＋</span> リブートバン
            </span>
            <span>
              <span style={{ color: "#ffd54f" }}>◆</span> ピン
            </span>
          </div>
        </div>
      )}
    </>
  );
}
