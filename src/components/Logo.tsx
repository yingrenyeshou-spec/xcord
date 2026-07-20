export const LOGO_GRADIENT = "linear-gradient(135deg, #4E86FF 0%, #7B6EF6 55%, #9B5CF0 100%)";

type LogoMarkProps = {
  size?: number;
  rounded?: string;
  className?: string;
};

/** The Social Hub glyph on its own (site icon, sidebar badge, auth screens). */
export function LogoMark({ size = 40, rounded = "rounded-2xl", className = "" }: LogoMarkProps) {
  return (
    <div
      className={`inline-flex items-center justify-center shrink-0 ${rounded} ${className}`}
      style={{ width: size, height: size, background: LOGO_GRADIENT }}
    >
      <svg viewBox="0 0 100 100" width={size * 0.56} height={size * 0.56} fill="none" aria-hidden="true">
        <g stroke="#FFFFFF" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round">
          <line x1="15" y1="15" x2="53" y2="53" />
          <line x1="53" y1="15" x2="15" y2="53" />
        </g>
        <circle cx="73" cy="34" r="8.3" fill="#FFFFFF" />
        <circle cx="91" cy="34" r="8.3" fill="#FFFFFF" />
      </svg>
    </div>
  );
}

type LogoProps = {
  size?: number;
  textClassName?: string;
  className?: string;
};

/** Icon + wordmark lockup ("Social Hub"). */
export default function Logo({ size = 40, textClassName = "text-xl", className = "" }: LogoProps) {
  return (
    <div className={`inline-flex items-center gap-3 ${className}`}>
      <LogoMark size={size} />
      <span className={`font-bold tracking-tight ${textClassName}`}>Social Hub</span>
    </div>
  );
}
