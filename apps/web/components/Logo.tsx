/**
 * Brand mark and wordmark.
 *
 * Inlined as JSX rather than loaded from /public as an <img>: the header logo
 * is above the fold on every page, so an extra network round trip for a 1KB
 * asset is pure latency. Inline SVG also inherits `currentColor`, which is what
 * lets the wordmark flip between light and dark surfaces for free.
 *
 * The standalone files in public/brand/ exist for external use — README,
 * press, social — where a URL is needed.
 */

export function Mark({ className = "h-7 w-7" }: { className?: string }) {
  // `gradientUnits="userSpaceOnUse"` with an id scoped per-render would be
  // safer against duplicate ids, but this mark renders at most twice per page
  // and a stable id keeps the markup readable.
  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      role="img"
      aria-label="Serve"
      fill="none"
    >
      <defs>
        <linearGradient
          id="serveMarkGrad"
          x1="5"
          y1="8"
          x2="26"
          y2="24"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#818cf8" />
          <stop offset="1" stopColor="#4338ca" />
        </linearGradient>
      </defs>
      <path
        d="M5 9 C 14 9, 14 16, 19 16"
        stroke="url(#serveMarkGrad)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M5 16 L 19 16"
        stroke="url(#serveMarkGrad)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M5 23 C 14 23, 14 16, 19 16"
        stroke="url(#serveMarkGrad)"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <circle cx="22.5" cy="16" r="4" fill="url(#serveMarkGrad)" />
    </svg>
  );
}

/**
 * Mark plus wordmark. The word is live text, not paths, so it stays selectable
 * and screen-reader friendly in the app shell. The path-based version in
 * public/brand/logo.svg is for contexts with no guaranteed font.
 */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 ${className}`}>
      <Mark className="h-6 w-6 shrink-0" />
      <span className="text-[15px] font-semibold tracking-tight">Serve</span>
    </span>
  );
}
