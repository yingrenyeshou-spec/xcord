import { createHash } from "crypto";

// 2026-12-15 連続スイープ 0341 #6: 翻訳・AI要約キャッシュが「どの本文から
// 生成されたか」を照合するためのハッシュ。生成中に投稿が編集されると、
// PATCH のキャッシュ削除の後に旧本文ベースの結果が upsert されて古い
// 訳文・要約が復活していた。保存時に投稿行を FOR UPDATE して現在の
// 本文ハッシュと比べ、食い違えばキャッシュしない (translate / ai-summary)。
// 参照時も sourceHash が入っている行は現在の本文と照合し、食い違えば
// キャッシュミスとして扱う。NULL の既存行は照合対象外 (次回編集で
// PATCH がキャッシュ行を捨てるため、古いまま残り続けることはない)。

export function postTextHash(content: string | null | undefined): string {
  return createHash("sha256").update(content ?? "", "utf8").digest("hex");
}

// AI要約は本文に加えて添付画像の有無も入力に使うため、画像も含める。
// 返信数・リポスト数は頻繁に変わるので含めない (含めるとキャッシュが
// ほぼ毎回外れて Gemini を呼び直すことになる)。
export function postSummarySourceHash(post: {
  content: string | null | undefined;
  images?: string[] | null;
  imageUrl?: string | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        content: post.content ?? "",
        images: post.images ?? [],
        imageUrl: post.imageUrl ?? null,
      }),
      "utf8"
    )
    .digest("hex");
}
