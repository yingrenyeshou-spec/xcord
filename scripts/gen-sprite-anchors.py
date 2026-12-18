#!/usr/bin/env python3
# コマ絵の重心アンカー anchor_x 生成 (2026-12-18 試行: krool / sephiroth)
#
# anchor_x の定義: 画像のアルファ重心 x が画像中心からどれだけずれているか。
# 単位は局所単位 (描画高さ66に正規化した座標系)。正 = 重心が右。
# 描画側は画像を -anchor_x*(frameDh/66) だけ左へずらして重心をキャラ中心に合わせる。
# 向き反転は ctx.scale(facing,1) の内側で描くため符号は自動で反転する。
#
# 処理: アルファ重心 → 局所単位換算 → モーション内中央値フィルタ(3コマ) → ±18クランプ → 小数1桁。
# 中央値フィルタとクランプは、砲弾・エフェクトの質量に重心が引かれるコマ
# (krool neutralB 等) の暴れを抑えるため。
#
# 使い方:
#   python3 gen-sprite-anchors.py krool sephiroth            # 計測のみ (manifest書換なし)
#   python3 gen-sprite-anchors.py --write krool sephiroth    # manifest に anchor_x を書く
#   python3 gen-sprite-anchors.py --write --all              # 全キャラ (展開時)
# 出力: ~/workspace/xcord-impl/sprite-anchors-<chars>.json (計測結果)
#
# 全キャラ展開の見積もり: 107,737コマ。単スレッド約53コマ/秒で約34分、
# 4並列で約9分 (実測は試行レポート参照)。manifest 1,462件の更新になるため
# push は容量分割が必要。フレーム素材自体の push とセットで行うこと
# (ローカル manifest は main 未送付コマを含む場合がある)。
import base64, io, json, os, statistics, sys, time
from concurrent.futures import ProcessPoolExecutor
from PIL import Image
import numpy as np

ROOT = os.path.expanduser("~/workspace/xcord-impl/repo/public/fighter-frames")
H = {"mario":78,"link":93,"pikachu":52,"kirby":54,"donkeyKong":100,"fox":79,
     "joker":88,"krool":92,"steve":78,"kazuya":86,"bowser":112,"ganondorf":114,
     "falcon":101,"samus":100,"yoshi":89,"marth":95,"sephiroth":102,"chrom":95,
     "littlemac":79,"rob":91}
CLAMP = 18.0

def centroid_anchor(path):
    """画像ファイル (.webp.b64 / .png.b64 / 素の画像) から anchor_x (局所単位) を返す。失敗時 None。"""
    try:
        raw = open(path, "rb").read()
        if path.endswith(".b64"):
            raw = base64.b64decode(raw)
        img = Image.open(io.BytesIO(raw)).convert("RGBA")
        a = np.asarray(img)[:, :, 3].astype(np.float64)
        total = a.sum()
        if total <= 0:
            return None
        iw, ih = img.size
        cx = float((a.sum(axis=0) * np.arange(iw)).sum() / total)
        return (cx - iw / 2) * 66.0 / ih
    except Exception:
        return None

def process_motion(args):
    char, motion = args
    mdir = os.path.join(ROOT, char, motion)
    mpath = os.path.join(mdir, "manifest.json")
    if not os.path.isfile(mpath):
        return None
    man = json.load(open(mpath))
    if man.get("canvas"):
        return {"char": char, "motion": motion, "skipped": "canvas旧形式"}
    frames = man.get("frames", [])
    raw = []
    for fr in frames:
        p = os.path.join(mdir, fr.get("file", ""))
        raw.append(centroid_anchor(p) if os.path.isfile(p) else None)
    # 中央値フィルタ(3) → クランプ → 丸め。None は前後の値で補間、無ければ0。
    filled = []
    last = 0.0
    for v in raw:
        if v is not None:
            last = v
        filled.append(last)
    # 先頭の None 群は最初の有効値で埋める
    first_valid = next((v for v in raw if v is not None), 0.0)
    seen = False
    for i, v in enumerate(raw):
        if v is not None:
            seen = True
        elif not seen:
            filled[i] = first_valid
    # フィルタなし・クランプのみ。中央値/スパイク除去は位相遅れと交互コマ
    # (2素材混在で重心が交互に跳ぶ tauntSide 等) で残り跳びが増えた実測のため不採用。
    applied = [round(max(-CLAMP, min(CLAMP, v)), 1) for v in filled]
    return {"char": char, "motion": motion, "frames": len(frames),
            "raw": [None if v is None else round(v, 2) for v in raw],
            "applied": applied,
            "files": [fr.get("file") for fr in frames],
            "f": [fr.get("f") for fr in frames],
            "size": [fr.get("size") for fr in frames]}

def jumps(values, fs, h):
    out = []
    for i in range(len(values) - 1):
        if values[i] is None or values[i + 1] is None:
            continue
        if fs[i] is None or fs[i + 1] is None or not (1 <= fs[i + 1] - fs[i] <= 2):
            continue
        out.append(abs(values[i + 1] - values[i]) * h / 66)
    return out

def main():
    args = sys.argv[1:]
    write = "--write" in args
    args = [a for a in args if a != "--write"]
    if "--all" in args:
        chars = sorted(d for d in os.listdir(ROOT) if os.path.isdir(os.path.join(ROOT, d)))
    else:
        chars = args or ["krool", "sephiroth"]
    tasks = []
    for char in chars:
        cdir = os.path.join(ROOT, char)
        for motion in sorted(os.listdir(cdir)):
            if os.path.isdir(os.path.join(cdir, motion)):
                tasks.append((char, motion))
    t0 = time.time()
    with ProcessPoolExecutor(max_workers=4) as ex:
        results = [r for r in ex.map(process_motion, tasks) if r]
    elapsed = time.time() - t0
    total_frames = sum(r.get("frames", 0) for r in results)
    print(f"chars={chars} motions={len(results)} frames={total_frames} elapsed={elapsed:.1f}s rate={total_frames/max(elapsed,0.01):.0f}frames/s write={write}")

    report = {"chars": chars, "elapsed_sec": round(elapsed, 1), "frames": total_frames, "motions": []}
    for r in results:
        if "skipped" in r:
            report["motions"].append({"char": r["char"], "motion": r["motion"], "skipped": r["skipped"]})
            continue
        h = H.get(r["char"], 66)
        # 補正前: 重心の画面位置 = raw anchor。跳び = |Δraw|
        before = jumps(r["raw"], r["f"], h)
        # 補正後: 重心の画面位置 = raw - applied。跳び = |Δ(raw-applied)|
        resid = [None if rv is None else rv - av for rv, av in zip(r["raw"], r["applied"])]
        after = jumps(resid, r["f"], h)
        # 旧指標 jumpA (幅変化/2) も併記
        dws = [66 * s[0] / s[1] if s and s[1] else None for s in r["size"]]
        jump_a = []
        for i in range(len(dws) - 1):
            if dws[i] is None or dws[i + 1] is None or dws[i] > 220 or dws[i + 1] > 220:
                continue
            if r["f"][i] is None or r["f"][i + 1] is None or not (1 <= r["f"][i + 1] - r["f"][i] <= 2):
                continue
            jump_a.append(abs(dws[i + 1] - dws[i]) / 2 * h / 66)
        def agg(xs):
            return {"mean": round(statistics.mean(xs), 2) if xs else None,
                    "max": round(max(xs), 1) if xs else None, "pairs": len(xs)}
        report["motions"].append({
            "char": r["char"], "motion": r["motion"], "frames": r["frames"],
            "before_centroid": agg(before), "after": agg(after), "jumpA_width": agg(jump_a),
            "clamped_frames": sum(1 for rv, av in zip(r["raw"], r["applied"]) if rv is not None and abs(rv) > CLAMP),
            "missing": sum(1 for rv in r["raw"] if rv is None),
        })
        if write:
            mpath = os.path.join(ROOT, r["char"], r["motion"], "manifest.json")
            man = json.load(open(mpath))
            for fr, av in zip(man["frames"], r["applied"]):
                fr["anchor_x"] = av
            with open(mpath, "w") as fh:
                json.dump(man, fh, ensure_ascii=False, indent=1)
    raw_out = os.path.expanduser(f"~/workspace/xcord-impl/sprite-anchors-raw-{'-'.join(chars)}.json")
    json.dump({f"{r['char']}/{r['motion']}": {"raw": r.get("raw"), "applied": r.get("applied"), "files": r.get("files"), "f": r.get("f")} for r in results if "raw" in r}, open(raw_out, "w"), ensure_ascii=False)
    out = os.path.expanduser(f"~/workspace/xcord-impl/sprite-anchors-{'-'.join(chars)}.json")
    json.dump(report, open(out, "w"), ensure_ascii=False, indent=1)
    # キャラ別サマリ
    for char in chars:
        ms = [m for m in report["motions"] if m["char"] == char and "before_centroid" in m]
        def wmean(key):
            pairs = sum(m[key]["pairs"] for m in ms)
            return round(sum((m[key]["mean"] or 0) * m[key]["pairs"] for m in ms) / pairs, 2) if pairs else None
        worse = [m for m in ms if m["after"]["mean"] is not None and m["before_centroid"]["mean"] is not None
                 and m["after"]["mean"] > m["before_centroid"]["mean"] + 0.05]
        print(f"{char}: motions={len(ms)} frames={sum(m['frames'] for m in ms)} "
              f"before_mean={wmean('before_centroid')}px after_mean={wmean('after')}px jumpA_mean={wmean('jumpA_width')}px "
              f"worse_motions={len(worse)}")
        for m in sorted(worse, key=lambda m: -(m["after"]["mean"] - m["before_centroid"]["mean"]))[:10]:
            print(f"  WORSE {m['motion']}: {m['before_centroid']['mean']} -> {m['after']['mean']}px (max {m['before_centroid']['max']}->{m['after']['max']}, clamped={m['clamped_frames']})")
    print("report:", out)

if __name__ == "__main__":
    main()
