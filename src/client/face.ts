import { FACE_PARTS, type Face } from '../net/protocol';

/**
 * Players' faces, built from parts (protocol.ts FACE_PARTS: how many of each). Drawn as inline SVG so
 * any face is one small string, with no files to fetch, and with no ids inside (many faces share a
 * page): shading is a darker shape under a lighter one, never a gradient.
 *
 * The drawing, on a 100 x 100 view: a round head (centre 50,60; 35 wide, 32 tall each way) with the
 * game's dark outline, eyes on y 56 at x 36 and 64, the mouth round y 75, and the top above y 46 so
 * it clears every pair of eyes. Shapes are chunky on purpose: a face is often 28 px across.
 */
const INK = '#12072f';
const MOUTH = '#6a1238';
const TONGUE = '#ff7d9c';

/** Skin: the face's colour, its shaded rim, and the blush on its cheeks. */
const SKINS: { base: string; shade: string; blush: string }[] = [
  { base: '#ffd6ad', shade: '#eba873', blush: '#ff7f8e' }, // peach
  { base: '#e6ab78', shade: '#c07d4a', blush: '#f0665f' }, // honey
  { base: '#a9714a', shade: '#7d4c2d', blush: '#e0564e' }, // cocoa
  { base: '#93d4ff', shade: '#5a9eea', blush: '#b98cff' }, // sky
  { base: '#c9b6ff', shade: '#9478ea', blush: '#ff86c8' }, // lilac
  { base: '#a8efb4', shade: '#5fc587', blush: '#ffa07a' }, // mint
];

const line = (d: string, w = 4.5) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
/** One drawing for both eyes: `X` in it is the eye's centre, and `X+n` / `X-n` a point beside it. */
const pair = (shape: string) =>
  [36, 64].map((cx) => shape.replace(/X([+-][\d.]+)?/g, (_, d: string | undefined) => String(+(cx + Number(d ?? 0)).toFixed(1)))).join('');

/** A five-pointed star round (0,0), for the star eyes and the wizard's hat. */
const star = (r: number, inner = 0.48) =>
  Array.from({ length: 10 }, (_, i) => {
    const a = (Math.PI * i) / 5 - Math.PI / 2;
    const d = i % 2 ? r * inner : r;
    return `${i ? 'L' : 'M'}${(Math.cos(a) * d).toFixed(1)} ${(Math.sin(a) * d).toFixed(1)}`;
  }).join('') + 'Z';

const EYES = [
  // Bright: dark ovals with a glint.
  pair(`<ellipse cx="X" cy="56" rx="5.2" ry="6.6" fill="${INK}"/><circle cx="X+1.9" cy="53.4" r="1.9" fill="#fff"/>`),
  // Wide: big whites, looking a little to the side.
  pair(`<ellipse cx="X" cy="55.5" rx="8.2" ry="9.4" fill="#fff" stroke="${INK}" stroke-width="3"/><circle cx="X+1.6" cy="57" r="4.6" fill="${INK}"/><circle cx="X+3" cy="55" r="1.6" fill="#fff"/>`),
  // Happy: shut in a smile.
  pair(line('MX-7 59Q X 48 X+7 59', 4.8)),
  // Sleepy: half under their lids.
  pair(`<path d="MX-6.5 55h13a6.5 6.5 0 0 1-13 0z" fill="${INK}"/>${line('MX-9 54.5h18', 4)}`),
  // Lenses: square glowing goggles (the computer's eyes).
  `${line('M45 55h10', 4)}${pair(`<rect x="X-10.5" y="45.5" width="21" height="20" rx="6.5" fill="${INK}"/><rect x="X-7" y="49" width="14" height="13" rx="3.8" fill="#6ff2ff"/><path d="MX-4.2 58.5v-3.3a3 3 0 0 1 3-3h2.6" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>`)}`,
  // Starry: a gold star in each.
  [36, 64].map((cx) => `<path transform="translate(${cx} 56.5)" d="${star(9.6)}" fill="#ffd84a" stroke="${INK}" stroke-width="2.8" stroke-linejoin="round"/><circle cx="${cx - 1.6}" cy="54.6" r="1.5" fill="#fff"/>`).join(''),
];

const MOUTHS = [
  // Smile.
  line('M40 73Q50 83 60 73'),
  // Grin: a row of teeth (on the computer, a speaker grille).
  `<rect x="37.5" y="70" width="25" height="11" rx="5.5" fill="#fff" stroke="${INK}" stroke-width="3.2"/><path d="M45.8 71v9M54.2 71v9" stroke="${INK}" stroke-width="2.4"/>`,
  // Oh!
  `<ellipse cx="50" cy="76.5" rx="5.2" ry="6.2" fill="${MOUTH}" stroke="${INK}" stroke-width="3.2"/>`,
  // Laugh: wide open, tongue showing.
  `<path d="M37.5 70.5Q50 68.5 62.5 70.5Q62 86.5 50 86.5Q38 86.5 37.5 70.5Z" fill="${MOUTH}" stroke="${INK}" stroke-width="3.2" stroke-linejoin="round"/><path d="M43.5 83.2Q50 77.5 56.5 83.2Q50 86.8 43.5 83.2Z" fill="${TONGUE}"/>`,
  // Grumpy.
  line('M41 79Q50 71 59 79'),
  // Cheeky: a smile with the tongue out.
  `<path d="M47.5 77.5v4.3a4.8 4.8 0 0 0 9.6 0v-4.3z" fill="${TONGUE}" stroke="${INK}" stroke-width="2.6" stroke-linejoin="round"/>${line('M39 72.5Q50 83 61 72.5')}`,
];

/** What goes behind the head (so far only the cat ears, which take the face's colour). */
const topBehind = (n: number, skin: (typeof SKINS)[number]) => {
  if (n !== 5) return '';
  const ear = (flip: boolean) =>
    `<g${flip ? ' transform="matrix(-1 0 0 1 100 0)"' : ''}><path d="M19.5 52L13.5 15.5Q13 10.5 17.2 12.6L46 29Z" fill="${skin.base}" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/><path d="M22 38L19.6 20.5L34 29Z" fill="#ff9db8"/></g>`;
  return ear(false) + ear(true);
};

/** What sits on the head, drawn over it. */
const topFront = (n: number) => {
  const o = `stroke="${INK}" stroke-width="4" stroke-linejoin="round"`;
  switch (n) {
    case 1: // Hair: a swept fringe with a tuft.
      return (
        `<path d="M44 20C40 10 47 4 57 5.5C52.5 9 53 14 57 19Z" fill="#5b3420" ${o}/>` +
        `<path d="M14 54C10 28 30 16.5 50 16.5C70 16.5 90 28 86 54C82.5 46 77 41 69 38.5C57 43.5 41 43.5 31 39C23 42 17.5 47 14 54Z" fill="#5b3420" ${o}/>` +
        `<path d="M27 30C33 24 42 21.5 50 21.5" fill="none" stroke="#9a6238" stroke-width="3.6" stroke-linecap="round"/>`
      );
    case 2: // Bobble hat.
      return (
        `<circle cx="50" cy="11" r="8.5" fill="#fff4dc" ${o}/>` +
        `<path d="M17 40C17 22 33 14.5 50 14.5C67 14.5 83 22 83 40Z" fill="#f2554a" ${o}/>` +
        `<path d="M27 27C32 21.5 40 19 48 19" fill="none" stroke="#ff9a8c" stroke-width="3.6" stroke-linecap="round"/>` +
        `<rect x="12" y="33" width="76" height="13" rx="6.5" fill="#fff4dc" ${o}/>` +
        `<path d="M28 36v7M39 36v7M50 36v7M61 36v7M72 36v7" stroke="#e3c79a" stroke-width="2.6" stroke-linecap="round"/>`
      );
    case 3: // Crown.
      return (
        `<path d="M24 40L18 15L36 25L50 6L64 25L82 15L76 40Q50 30 24 40Z" fill="#ffd23f" ${o}/>` +
        `<path d="M27 35.5Q50 26 73 35.5" fill="none" stroke="#e08a12" stroke-width="3.4" stroke-linecap="round"/>` +
        `<circle cx="50" cy="20" r="4" fill="#ff5d7a" stroke="${INK}" stroke-width="2.4"/>` +
        `<circle cx="18" cy="14" r="3.6" fill="#fff6c4" stroke="${INK}" stroke-width="2.4"/><circle cx="82" cy="14" r="3.6" fill="#fff6c4" stroke="${INK}" stroke-width="2.4"/><circle cx="50" cy="6" r="3.6" fill="#fff6c4" stroke="${INK}" stroke-width="2.4"/>`
      );
    case 4: // Wizard's hat, with a star.
      return (
        `<ellipse cx="50" cy="37" rx="40" ry="8" fill="#5a36c8" ${o}/>` +
        `<path d="M25 37C31 24 40 9 63 3C58.5 11 66 23 75 37Q50 43.5 25 37Z" fill="#7d55f0" ${o}/>` +
        `<path d="M27.5 33.5Q50 40 72.5 33.5" fill="none" stroke="#ffd23f" stroke-width="4.2" stroke-linecap="round"/>` +
        `<path transform="translate(49 22)" d="${star(6.2)}" fill="#ffe26b"/>`
      );
    default:
      return ''; // nothing (0), or cat ears (5), which are behind the head
  }
};

/** A face as an inline SVG (100 x 100 view, sized by CSS through `cls`). */
export function faceSvg(face: Face, cls = 'face'): string {
  const skin = SKINS[face.skin] ?? SKINS[0];
  return (
    `<svg class="${cls}" viewBox="0 0 100 100" aria-hidden="true">` +
    topBehind(face.top, skin) +
    `<ellipse cx="50" cy="60" rx="35" ry="32" fill="${skin.shade}" stroke="${INK}" stroke-width="4"/>` +
    `<ellipse cx="50" cy="57.5" rx="31.5" ry="27.5" fill="${skin.base}"/>` +
    `<ellipse cx="33" cy="41" rx="8" ry="4.2" fill="#fff" opacity=".5" transform="rotate(-28 33 41)"/>` +
    `<ellipse cx="24.5" cy="68" rx="5.8" ry="3.8" fill="${skin.blush}" opacity=".6"/><ellipse cx="75.5" cy="68" rx="5.8" ry="3.8" fill="${skin.blush}" opacity=".6"/>` +
    (EYES[face.eyes] ?? EYES[0]) +
    (MOUTHS[face.mouth] ?? MOUTHS[0]) +
    topFront(face.top) +
    `</svg>`
  );
}

/** The parts in the order the builder shows them, with their labels. */
export const PART_LABELS: { key: keyof Face; label: string }[] = [
  { key: 'skin', label: 'Colour' },
  { key: 'eyes', label: 'Eyes' },
  { key: 'mouth', label: 'Mouth' },
  { key: 'top', label: 'Top' },
];

export const partCount = (key: keyof Face) => FACE_PARTS[key];
