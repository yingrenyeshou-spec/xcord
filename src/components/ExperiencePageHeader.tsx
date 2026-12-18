"use client";

import { useId, type ReactNode } from "react";

type ExperiencePageHeaderProps = {
  eyebrow: string;
  title: string;
  description?: string;
  icon?: ReactNode;
  compact?: boolean;
  children?: ReactNode;
};

/**
 * Shared editorial header for non-conversation workspaces.
 * It adds a consistent visual hierarchy without changing page data or behavior.
 */
export default function ExperiencePageHeader({
  eyebrow,
  title,
  description,
  icon,
  compact = false,
  children,
}: ExperiencePageHeaderProps) {
  const titleId = useId();

  return (
    <section
      className={`xc-experience-hero${compact ? " is-compact" : ""}`}
      aria-labelledby={titleId}
    >
      <div className="xc-experience-hero__grid" aria-hidden="true" />
      <div className="xc-experience-hero__glow" aria-hidden="true" />
      <div className="xc-experience-hero__content">
        {icon ? (
          <span className="xc-experience-hero__icon" aria-hidden="true">
            {icon}
          </span>
        ) : null}
        <div className="xc-experience-hero__copy">
          <p className="xc-experience-hero__eyebrow">
            <span aria-hidden="true" />
            {eyebrow}
          </p>
          <h1 id={titleId}>{title}</h1>
          {description ? <p className="xc-experience-hero__description">{description}</p> : null}
        </div>
      </div>
      {children ? <div className="xc-experience-hero__aside">{children}</div> : null}
    </section>
  );
}
