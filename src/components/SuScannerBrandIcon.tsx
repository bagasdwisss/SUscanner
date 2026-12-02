import { useId } from "react";

interface SuScannerBrandIconProps {
  className?: string;
}

/**
 * Emblema vektor SU-Scanner yang selaras dengan favicon browser (`src/app/icon.svg`)
 * dan sistem desain BloomFi (Dark Indigo `#242140`/`#322E59`, Lavender `#C7C8F2`,
 * Periwinkle `#E8E8FA`, dan aksen lock `#34D399`), merepresentasikan pemindaian
 * dokumen Surat Ukur, deteksi sudut perspektif, dan poligon Peta Bidang.
 */
export function SuScannerBrandIcon({ className = "h-9 w-9" }: SuScannerBrandIconProps) {
  const uid = useId().replace(/:/g, "");
  const bgId = `su-bg-${uid}`;
  const beamId = `su-beam-${uid}`;
  const glowId = `su-glow-${uid}`;

  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={bgId} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#322E59" />
          <stop offset="1" stopColor="#242140" />
        </linearGradient>
        <linearGradient id={beamId} x1="9" y1="34" x2="55" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#C7C8F2" stopOpacity="0" />
          <stop offset="0.18" stopColor="#C7C8F2" />
          <stop offset="0.5" stopColor="#FFFFFF" />
          <stop offset="0.82" stopColor="#C7C8F2" />
          <stop offset="1" stopColor="#C7C8F2" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={glowId} x1="9" y1="34" x2="55" y2="34" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#C7C8F2" stopOpacity="0" />
          <stop offset="0.5" stopColor="#C7C8F2" stopOpacity="0.48" />
          <stop offset="1" stopColor="#C7C8F2" stopOpacity="0" />
        </linearGradient>
      </defs>

      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="16"
        fill={`url(#${bgId})`}
        stroke="#C7C8F2"
        strokeOpacity="0.65"
        strokeWidth="2"
      />

      <path d="M11 19V11H19" stroke="#C7C8F2" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M45 11H53V19" stroke="#C7C8F2" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M11 45V53H19" stroke="#C7C8F2" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M45 53H53V45" stroke="#C7C8F2" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />

      <path d="M18 14H38.5L46 21.5V50H18V14Z" fill="#FFFFFF" />
      <path d="M38.5 14V21.5H46L38.5 14Z" fill="#C7C8F2" />

      <rect x="22" y="19" width="12.5" height="2.6" rx="1.3" fill="#242140" />
      <rect x="22" y="23.5" width="8.5" height="1.8" rx="0.9" fill="#9E9CB5" />
      <circle cx="41.5" cy="25.5" r="2" fill="#34D399" />

      <polygon
        points="23.5,31.5 38.5,29 41.5,43 25,45.5"
        fill="#E8E8FA"
        stroke="#242140"
        strokeWidth="2.2"
        strokeLinejoin="round"
      />
      <circle cx="23.5" cy="31.5" r="2" fill="#242140" stroke="#C7C8F2" strokeWidth="1" />
      <circle cx="38.5" cy="29" r="2" fill="#242140" stroke="#C7C8F2" strokeWidth="1" />
      <circle cx="41.5" cy="43" r="2" fill="#242140" stroke="#C7C8F2" strokeWidth="1" />
      <circle cx="25" cy="45.5" r="2" fill="#242140" stroke="#C7C8F2" strokeWidth="1" />

      <rect x="9" y="31.5" width="46" height="7" rx="3.5" fill={`url(#${glowId})`} />
      <rect x="9" y="33.8" width="46" height="2.4" rx="1.2" fill={`url(#${beamId})`} />
    </svg>
  );
}
