"use client";

import { Instagram, ExternalLink } from "lucide-react";

function normalizeHandle(value?: string | null) {
  return (value || "").trim().replace(/^@+/, "");
}

export default function ProfileSocialLinks({ xHandle, instagramHandle, compact = false }: { xHandle?: string | null; instagramHandle?: string | null; compact?: boolean }) {
  const x = normalizeHandle(xHandle);
  const instagram = normalizeHandle(instagramHandle);
  if (!x && !instagram) return null;

  return (
    <div className={compact ? "flex items-center gap-1.5 flex-wrap" : "flex items-center gap-2 flex-wrap mt-3"}>
      {x && (
        <a
          href={`https://x.com/${encodeURIComponent(x)}`}
          target="_blank"
          rel="noreferrer"
          className="profile-social-link profile-social-x inline-flex items-center gap-1.5 rounded-full border border-app bg-tertiary/50 px-3 py-1.5 text-[13px] text-muted hover:text-primary hover:border-[var(--accent)] transition-colors"
          title={`X @${x}`}
        >
          <span className="font-bold text-primary">𝕏</span> @{x}
          <ExternalLink size={11} />
        </a>
      )}
      {instagram && (
        <a
          href={`https://www.instagram.com/${encodeURIComponent(instagram)}/`}
          target="_blank"
          rel="noreferrer"
          className="profile-social-link profile-social-instagram inline-flex items-center gap-1.5 rounded-full border border-app bg-tertiary/50 px-3 py-1.5 text-[13px] text-muted hover:text-primary hover:border-[var(--accent)] transition-colors"
          title={`Instagram @${instagram}`}
        >
          <Instagram size={13} /> @{instagram}
          <ExternalLink size={11} />
        </a>
      )}
    </div>
  );
}
