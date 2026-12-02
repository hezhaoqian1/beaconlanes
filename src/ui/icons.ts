import type { HeroId, HeroSilhouette, SkillSlot } from '../data/types';

const SAFE_COLOR_RE =
  /^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{4}|[0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

function sanitizeSvgColor(raw: string, fallback = '#d8a24a'): string {
  return SAFE_COLOR_RE.test(raw) ? raw : fallback;
}

/**
 * 100% 程序化生成的原创几何 SVG 图形（"烽火与星图"美学，零外部素材文件）。
 */
export function renderHeroSilhouetteSvg(
  silhouette: HeroSilhouette,
  color: string,
  accent: string,
): string {
  const c = sanitizeSvgColor(color, '#d8a24a');
  const a = sanitizeSvgColor(accent, '#fff3d1');

  switch (silhouette) {
    case 'shield':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <polygon points="24,4 42,12 38,34 24,44 10,34 6,12" fill="${c}" fill-opacity="0.22" stroke="${c}" stroke-width="2.5"/>
        <polygon points="24,11 35,16 32,31 24,37 16,31 13,16" fill="${a}" fill-opacity="0.28" stroke="${a}" stroke-width="1.5"/>
        <line x1="24" y1="11" x2="24" y2="37" stroke="${a}" stroke-width="2"/>
      </svg>`;
    case 'blade':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <path d="M10,38 L35,8 L40,13 L18,40 Z" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="2.4"/>
        <path d="M12,26 Q26,18 39,10" fill="none" stroke="${a}" stroke-width="2" stroke-linecap="round"/>
        <line x1="8" y1="33" x2="18" y2="41" stroke="${a}" stroke-width="3" stroke-linecap="round"/>
      </svg>`;
    case 'wing':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <polygon points="24,6 42,20 28,24 38,40 24,31 10,40 20,24 6,20" fill="${c}" fill-opacity="0.25" stroke="${c}" stroke-width="2.2"/>
        <polygon points="24,12 30,24 24,35 18,24" fill="${a}" fill-opacity="0.45"/>
      </svg>`;
    case 'star':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="16" fill="none" stroke="${c}" stroke-width="1.8" stroke-dasharray="4 3"/>
        <polygon points="24,5 28.5,19.5 43,24 28.5,28.5 24,43 19.5,28.5 5,24 19.5,19.5" fill="${c}" fill-opacity="0.32" stroke="${a}" stroke-width="1.8"/>
        <circle cx="24" cy="24" r="4" fill="${a}"/>
      </svg>`;
    case 'bow':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <path d="M16,8 C34,12 34,36 16,40" fill="none" stroke="${c}" stroke-width="3" stroke-linecap="round"/>
        <line x1="16" y1="8" x2="16" y2="40" stroke="${a}" stroke-width="1.4" stroke-dasharray="2 2"/>
        <line x1="9" y1="24" x2="39" y2="24" stroke="${a}" stroke-width="2.4" stroke-linecap="round"/>
        <polygon points="42,24 33,19 35,24 33,29" fill="${c}"/>
        <path d="M12,20 L7,24 L12,28" fill="none" stroke="${c}" stroke-width="2" stroke-linecap="round"/>
      </svg>`;
    case 'lantern':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="17" fill="${c}" fill-opacity="0.14" stroke="${a}" stroke-width="1.5" stroke-dasharray="5 3"/>
        <polygon points="24,10 34,19 31,34 17,34 14,19" fill="${c}" fill-opacity="0.35" stroke="${c}" stroke-width="2.2"/>
        <circle cx="24" cy="23" r="4.5" fill="${a}"/>
        <line x1="24" y1="5" x2="24" y2="10" stroke="${a}" stroke-width="2.2"/>
      </svg>`;
    case 'bell':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="8.5" r="3" fill="none" stroke="${a}" stroke-width="2.2"/>
        <path d="M16,16 C16,11.5 32,11.5 32,16 L36,33 L12,33 Z" fill="${c}" fill-opacity="0.28" stroke="${c}" stroke-width="2.4" stroke-linejoin="round"/>
        <path d="M9.5,35.5 L38.5,35.5" stroke="${a}" stroke-width="2.6" stroke-linecap="round"/>
        <line x1="24" y1="14" x2="24" y2="33" stroke="${a}" stroke-width="1.5" stroke-opacity="0.72"/>
        <circle cx="24" cy="39.5" r="3.2" fill="${a}"/>
      </svg>`;
    case 'compass':
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="18" fill="${c}" fill-opacity="0.14" stroke="${c}" stroke-width="2.2" stroke-dasharray="6 3"/>
        <circle cx="24" cy="24" r="12" fill="none" stroke="${a}" stroke-width="1.6"/>
        <polygon points="24,6 28,20 42,24 28,28 24,42 20,28 6,24 20,20" fill="${c}" fill-opacity="0.38" stroke="${a}" stroke-width="1.6" stroke-linejoin="round"/>
        <circle cx="24" cy="24" r="3.4" fill="${a}"/>
      </svg>`;
    default:
      return `<svg viewBox="0 0 48 48" aria-hidden="true">
        <polygon points="24,6 40,24 24,42 8,24" fill="${c}" fill-opacity="0.26" stroke="${c}" stroke-width="2.4"/>
        <circle cx="24" cy="24" r="4" fill="${a}"/>
      </svg>`;
  }
}

export function renderSkillGlyphSvg(
  heroId: HeroId,
  slot: SkillSlot | 'P',
  color: string,
): string {
  const c = sanitizeSvgColor(color, '#d8a24a');

  if (heroId === 'windplume') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M5,23 C12,17 20,17 29,11" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M7,28 C14,23 22,23 31,17" fill="none" stroke="${c}" stroke-width="1.6" stroke-opacity="0.7" stroke-linecap="round"/>
          <polygon points="32,10 24,10 27,13 26,17" fill="${c}"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <line x1="6" y1="29" x2="18" y2="7" stroke="${c}" stroke-width="1.8" stroke-linecap="round"/>
          <line x1="8" y1="29" x2="25" y2="11" stroke="${c}" stroke-width="2.2" stroke-linecap="round"/>
          <line x1="10" y1="30" x2="30" y2="18" stroke="${c}" stroke-width="1.8" stroke-linecap="round"/>
          <polygon points="18,5 15,10 20,9" fill="${c}"/>
          <polygon points="27,9 21,11 25,15" fill="${c}"/>
          <polygon points="32,18 26,16 28,21" fill="${c}"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="14" cy="22" r="8" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="10 4"/>
          <circle cx="14" cy="22" r="3.5" fill="none" stroke="${c}" stroke-width="1.5" stroke-opacity="0.7"/>
          <path d="M18,16 L29,9" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
          <polygon points="31,7 24,8 28,13" fill="${c}"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="10" fill="none" stroke="${c}" stroke-width="1.8"/>
          <line x1="18" y1="4" x2="18" y2="11" stroke="${c}" stroke-width="2"/>
          <line x1="18" y1="25" x2="18" y2="32" stroke="${c}" stroke-width="2"/>
          <line x1="4" y1="18" x2="11" y2="18" stroke="${c}" stroke-width="2"/>
          <line x1="25" y1="18" x2="32" y2="18" stroke="${c}" stroke-width="2"/>
          <polygon points="18,13 22,18 18,23 14,18" fill="${c}"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <line x1="4" y1="30" x2="31" y2="5" stroke="${c}" stroke-width="3" stroke-linecap="round"/>
          <path d="M9,19 Q18,16 23,7" fill="none" stroke="${c}" stroke-width="1.5" stroke-opacity="0.75"/>
          <path d="M13,29 Q22,23 30,14" fill="none" stroke="${c}" stroke-width="1.5" stroke-opacity="0.75"/>
          <polygon points="33,3 23,6 28,11" fill="${c}"/>
        </svg>`;
    }
  }

  if (heroId === 'ironwall') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <polygon points="18,5 30,11 28,25 18,32 8,25 6,11" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="2"/>
          <polyline points="11,16 18,12 25,16" fill="none" stroke="${c}" stroke-width="1.8"/>
          <polyline points="11,22 18,18 25,22" fill="none" stroke="${c}" stroke-width="1.8"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M6,24 L21,18 L6,12" fill="none" stroke="${c}" stroke-width="2" stroke-opacity="0.65" stroke-linecap="round"/>
          <polygon points="19,8 30,13 28,25 19,30 14,24 14,14" fill="${c}" fill-opacity="0.28" stroke="${c}" stroke-width="2.2"/>
          <line x1="8" y1="18" x2="23" y2="18" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <polygon points="18,4 31,11 31,25 18,32 5,25 5,11" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="2.2"/>
          <polygon points="18,10 25,14 25,22 18,26 11,22 11,14" fill="${c}" fill-opacity="0.32" stroke="#8ef2ff" stroke-width="1.5"/>
          <circle cx="18" cy="18" r="3" fill="${c}"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="5" fill="${c}"/>
          <circle cx="18" cy="18" r="10" fill="none" stroke="${c}" stroke-width="2" stroke-dasharray="8 4"/>
          <circle cx="18" cy="18" r="14.5" fill="none" stroke="${c}" stroke-width="1.6" stroke-opacity="0.7" stroke-dasharray="5 4"/>
          <polygon points="18,3 21,8 15,8" fill="${c}"/>
          <polygon points="18,33 21,28 15,28" fill="${c}"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <polygon points="18,4 29,9 33,18 29,27 18,32 7,27 3,18 7,9" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="2.2"/>
          <polygon points="18,11 25,18 18,25 11,18" fill="${c}" fill-opacity="0.4" stroke="${c}" stroke-width="1.6"/>
          <line x1="18" y1="4" x2="18" y2="11" stroke="${c}" stroke-width="2"/>
          <line x1="18" y1="25" x2="18" y2="32" stroke="${c}" stroke-width="2"/>
          <line x1="3" y1="18" x2="11" y2="18" stroke="${c}" stroke-width="2"/>
          <line x1="25" y1="18" x2="33" y2="18" stroke="${c}" stroke-width="2"/>
        </svg>`;
    }
  }

  if (heroId === 'tidebreaker') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M5,24 C11,13 21,11 30,19 C23,19 17,22 12,28 Z" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>
          <polygon points="27,8 30,13 24,13" fill="${c}"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M6,26 C11,11 23,8 31,14" fill="none" stroke="${c}" stroke-width="2.6" stroke-linecap="round"/>
          <path d="M8,30 C16,18 24,18 31,24" fill="none" stroke="${c}" stroke-width="2" stroke-opacity="0.78" stroke-linecap="round"/>
          <polygon points="32,14 25,11 27,17" fill="${c}"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="12" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="2" stroke-dasharray="10 4"/>
          <line x1="11" y1="25" x2="25" y2="11" stroke="${c}" stroke-width="2.8" stroke-linecap="round"/>
          <line x1="12" y1="12" x2="24" y2="24" stroke="${c}" stroke-width="2" stroke-opacity="0.75" stroke-linecap="round"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <line x1="6" y1="30" x2="27" y2="9" stroke="${c}" stroke-width="2.2" stroke-dasharray="4 3" stroke-linecap="round"/>
          <polygon points="31,5 21,8 25,12 28,15" fill="${c}"/>
          <circle cx="9" cy="27" r="3.5" fill="none" stroke="${c}" stroke-width="2"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M4,27 C12,18 21,12 32,7" fill="none" stroke="${c}" stroke-width="3.6" stroke-linecap="round"/>
          <path d="M6,32 C16,24 24,19 33,15" fill="none" stroke="${c}" stroke-width="2.2" stroke-opacity="0.78" stroke-linecap="round"/>
          <polygon points="33,6 23,6 28,13" fill="${c}"/>
        </svg>`;
    }
  }

  if (heroId === 'nightswallow') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M7,27 C13,18 20,12 29,7 C26,16 21,23 12,28 Z" fill="${c}" fill-opacity="0.28" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>
          <line x1="9" y1="26" x2="26" y2="10" stroke="#fff3d1" stroke-width="1.5" stroke-linecap="round"/>
          <circle cx="27" cy="9" r="2.2" fill="#fff3d1"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M5,26 C11,15 19,11 30,8" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
          <path d="M31,26 C25,15 17,11 6,8" fill="none" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
          <polygon points="18,12 22,17 18,22 14,17" fill="#fff3d1"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <polygon points="8,26 14,20 11,17 16,13" fill="none" stroke="${c}" stroke-width="1.7" stroke-opacity="0.6" stroke-dasharray="3 2"/>
          <path d="M9,27 L27,9" fill="none" stroke="${c}" stroke-width="2.4" stroke-dasharray="5 3" stroke-linecap="round"/>
          <polygon points="30,6 20,9 24,13 27,16" fill="${c}" stroke="#fff3d1" stroke-width="1"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="12" fill="${c}" fill-opacity="0.14" stroke="${c}" stroke-width="2" stroke-dasharray="6 4"/>
          <path d="M10,22 Q18,12 26,22" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round"/>
          <line x1="11" y1="11" x2="25" y2="25" stroke="#fff3d1" stroke-width="2.2" stroke-linecap="round"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="12" fill="none" stroke="${c}" stroke-width="1.8" stroke-dasharray="8 4"/>
          <line x1="6" y1="27" x2="27" y2="6" stroke="${c}" stroke-width="2.8" stroke-linecap="round"/>
          <line x1="9" y1="30" x2="30" y2="9" stroke="#fff3d1" stroke-width="2" stroke-linecap="round"/>
          <polygon points="18,13 23,18 18,23 13,18" fill="${c}" stroke="#fff3d1" stroke-width="1.2"/>
        </svg>`;
    }
  }

  if (heroId === 'starspark') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="10" cy="24" r="3.5" fill="${c}"/>
          <circle cx="26" cy="24" r="3.5" fill="${c}"/>
          <polygon points="18,6 20.5,12 26.5,14.5 20.5,17 18,23 15.5,17 9.5,14.5 15.5,12" fill="${c}" fill-opacity="0.4" stroke="#fff3d1" stroke-width="1.3"/>
          <line x1="12" y1="22" x2="16" y2="17" stroke="${c}" stroke-width="1.8"/>
          <line x1="24" y1="22" x2="20" y2="17" stroke="${c}" stroke-width="1.8"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="11" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="1.8" stroke-dasharray="5 3"/>
          <polygon points="18,7 21,15 29,18 21,21 18,29 15,21 7,18 15,15" fill="${c}" fill-opacity="0.45" stroke="${c}" stroke-width="1.8"/>
          <circle cx="18" cy="18" r="3" fill="#fff3d1"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M5,28 L29,8" stroke="${c}" stroke-width="8" stroke-opacity="0.22" stroke-linecap="round"/>
          <path d="M6,27 L28,9" stroke="${c}" stroke-width="2.4" stroke-dasharray="6 4" stroke-linecap="round"/>
          <polygon points="12,20 14,22 12,24 10,22" fill="#fff3d1"/>
          <polygon points="20,14 22,16 20,18 18,16" fill="#fff3d1"/>
          <polygon points="27,8 29,10 27,12 25,10" fill="#fff3d1"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="12" fill="none" stroke="${c}" stroke-width="1.8" stroke-dasharray="5 4"/>
          <circle cx="18" cy="18" r="4" fill="${c}"/>
          <polygon points="18,4 21,10 15,10" fill="${c}"/>
          <polygon points="18,32 21,26 15,26" fill="${c}"/>
          <polygon points="4,18 10,15 10,21" fill="${c}"/>
          <polygon points="32,18 26,15 26,21" fill="${c}"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <ellipse cx="18" cy="27" rx="12" ry="4.5" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.8"/>
          <path d="M27,5 L18,21" stroke="${c}" stroke-width="4" stroke-linecap="round"/>
          <circle cx="18" cy="21" r="6" fill="${c}" stroke="#fff3d1" stroke-width="1.6"/>
          <line x1="22" y1="6" x2="15" y2="16" stroke="#fff3d1" stroke-width="1.6" stroke-linecap="round"/>
        </svg>`;
    }
  }

  if (heroId === 'lanternkeeper') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="12" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="1.8" stroke-dasharray="4 3"/>
          <polygon points="18,9 25,16 23,26 13,26 11,16" fill="${c}" fill-opacity="0.34" stroke="${c}" stroke-width="2"/>
          <circle cx="18" cy="18" r="3.2" fill="#fdba74"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="12" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="2"/>
          <rect x="16" y="10" width="4" height="16" rx="1" fill="${c}"/>
          <rect x="10" y="16" width="16" height="4" rx="1" fill="${c}"/>
          <circle cx="18" cy="18" r="2.2" fill="#fdba74"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <polygon points="18,4 30,10 28,24 18,32 8,24 6,10" fill="${c}" fill-opacity="0.22" stroke="${c}" stroke-width="2.2"/>
          <polygon points="18,10 24,14 23,22 18,26 13,22 12,14" fill="#fdba74" fill-opacity="0.38" stroke="#fff3d1" stroke-width="1.4"/>
          <circle cx="18" cy="18" r="2.8" fill="#fff3d1"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <line x1="7" y1="29" x2="29" y2="7" stroke="${c}" stroke-width="7" stroke-opacity="0.18" stroke-linecap="round"/>
          <polyline points="8,24 14,18 8,12" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          <polyline points="16,24 22,18 16,12" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          <polyline points="24,24 30,18 24,12" fill="none" stroke="#fdba74" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="13" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="2"/>
          <polygon points="18,5 21,14 30,18 21,22 18,31 15,22 6,18 15,14" fill="${c}" fill-opacity="0.45" stroke="#fff3d1" stroke-width="1.5"/>
          <circle cx="18" cy="18" r="4" fill="#fff3d1"/>
        </svg>`;
    }
  }

  if (heroId === 'duskbell') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M12,13 C12,9.5 24,9.5 24,13 L26.5,24 L9.5,24 Z" fill="${c}" fill-opacity="0.3" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>
          <circle cx="18" cy="27.5" r="2.2" fill="#99f6e4"/>
          <path d="M6,15 A12,12 0 0,0 6,24" fill="none" stroke="#99f6e4" stroke-width="1.7" stroke-linecap="round"/>
          <path d="M30,15 A12,12 0 0,1 30,24" fill="none" stroke="#99f6e4" stroke-width="1.7" stroke-linecap="round"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <path d="M8,25 A10,10 0 0,1 18,15" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M12,28 A15,15 0 0,1 26,12" fill="none" stroke="${c}" stroke-width="2.2" stroke-linecap="round"/>
          <path d="M17,30 A20,20 0 0,1 31,9" fill="none" stroke="#99f6e4" stroke-width="1.8" stroke-linecap="round"/>
          <circle cx="9" cy="26" r="3" fill="${c}"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="13" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="2" stroke-dasharray="6 3"/>
          <path d="M13,15 C13,11.5 23,11.5 23,15 L25,24 L11,24 Z" fill="${c}" fill-opacity="0.34" stroke="#99f6e4" stroke-width="1.8" stroke-linejoin="round"/>
          <circle cx="18" cy="26.8" r="2" fill="#99f6e4"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="11.5" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="2"/>
          <line x1="10" y1="26" x2="26" y2="10" stroke="#99f6e4" stroke-width="2.4" stroke-linecap="round"/>
          <polygon points="18,4 20.5,9.5 15.5,9.5" fill="${c}"/>
          <polygon points="18,32 20.5,26.5 15.5,26.5" fill="${c}"/>
          <polygon points="4,18 9.5,15.5 9.5,20.5" fill="${c}"/>
          <polygon points="32,18 26.5,15.5 26.5,20.5" fill="${c}"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <ellipse cx="18" cy="27.5" rx="13" ry="4.5" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="1.8"/>
          <path d="M12,11 C12,7 24,7 24,11 L27,24 L9,24 Z" fill="${c}" fill-opacity="0.4" stroke="#99f6e4" stroke-width="2" stroke-linejoin="round"/>
          <circle cx="18" cy="26.8" r="2.4" fill="#fff3d1"/>
        </svg>`;
    }
  }

  if (heroId === 'wayweaver') {
    switch (slot) {
      case 'P':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <line x1="6" y1="28" x2="29" y2="7" stroke="${c}" stroke-width="2.4" stroke-linecap="round"/>
          <polygon points="30,6 21,8 24,12 28,15" fill="#ecfccb"/>
          <circle cx="15" cy="20" r="6.5" fill="none" stroke="${c}" stroke-width="1.6" stroke-dasharray="3 2.5"/>
          <circle cx="15" cy="20" r="2.2" fill="#ecfccb"/>
        </svg>`;
      case 'Q':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="12" fill="${c}" fill-opacity="0.18" stroke="${c}" stroke-width="2" stroke-dasharray="5 3"/>
          <polygon points="18,8 26,18 18,28 10,18" fill="${c}" fill-opacity="0.34" stroke="#ecfccb" stroke-width="1.8"/>
          <circle cx="18" cy="18" r="3" fill="#ecfccb"/>
        </svg>`;
      case 'W':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <line x1="12" y1="6" x2="12" y2="30" stroke="#ecfccb" stroke-width="2.4" stroke-linecap="round"/>
          <polygon points="12,8 29,12.5 23,16.5 29,20.5 12,23" fill="${c}" fill-opacity="0.38" stroke="${c}" stroke-width="1.8" stroke-linejoin="round"/>
          <ellipse cx="18" cy="29" rx="11" ry="3.2" fill="none" stroke="${c}" stroke-width="1.5" stroke-dasharray="4 2.5"/>
        </svg>`;
      case 'E':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <line x1="7" y1="29" x2="29" y2="7" stroke="${c}" stroke-width="2.6" stroke-linecap="round"/>
          <polyline points="8,16 15,18 13,25" fill="none" stroke="#ecfccb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          <polyline points="28,20 21,18 23,11" fill="none" stroke="#ecfccb" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
          <circle cx="18" cy="18" r="2.6" fill="${c}"/>
        </svg>`;
      case 'R':
        return `<svg viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="13.5" fill="${c}" fill-opacity="0.16" stroke="${c}" stroke-width="2"/>
          <circle cx="18" cy="18" r="8" fill="none" stroke="#ecfccb" stroke-width="1.5" stroke-dasharray="3.5 2.5"/>
          <polygon points="18,4 20.5,14.5 32,18 20.5,21.5 18,32 15.5,21.5 4,18 15.5,14.5" fill="${c}" fill-opacity="0.42" stroke="#ecfccb" stroke-width="1.3"/>
          <circle cx="18" cy="18" r="2.8" fill="#ecfccb"/>
        </svg>`;
    }
  }

  return `<svg viewBox="0 0 36 36" aria-hidden="true">
    <polygon points="18,5 30,18 18,31 6,18" fill="${c}" fill-opacity="0.2" stroke="${c}" stroke-width="2"/>
    <circle cx="18" cy="18" r="4" fill="${c}"/>
  </svg>`;
}
