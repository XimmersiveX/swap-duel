/**
 * Each world's constellation (see renderConstellation in main.ts): its line art, and its 12 stars in
 * level order, in the art's 300 x 200 viewBox (from Fable, with the art). Keyed by the world's `bg`.
 */
export const CONSTELLATIONS: Record<string, { art: string; stars: [number, number][] }> = {
  'bg-dusk': {
    art: 'constellation-dusk',
    stars: [[150, 190], [150, 160], [118, 142], [100, 104], [118, 66], [150, 54], [182, 66], [200, 104], [182, 142], [150, 26], [226, 12], [150, 106]],
  },
  'bg-frost': {
    art: 'constellation-frost',
    stars: [[150, 63], [182, 81.5], [182, 118.5], [150, 137], [118, 118.5], [118, 81.5], [73.8, 56], [73.8, 144], [150, 188], [226.2, 144], [226.2, 56], [150, 12]],
  },
  'bg-tide': {
    art: 'constellation-tide',
    stars: [[22, 62], [62, 98], [112, 70], [170, 58], [226, 68], [270, 104], [232, 134], [170, 142], [152, 172], [108, 128], [20, 126], [224, 20]],
  },
  'bg-ember': {
    art: 'constellation-ember',
    stars: [[38, 100], [66, 168], [128, 182], [126, 116], [156, 80], [176, 24], [200, 58], [246, 92], [198, 108], [206, 146], [210, 184], [274, 44]],
  },
  'bg-light': {
    art: 'constellation-light',
    stars: [[22, 104], [64, 62], [112, 80], [150, 62], [188, 80], [236, 62], [278, 104], [214, 108], [150, 122], [86, 108], [150, 172], [150, 20]],
  },
  'bg-meadow': {
    art: 'constellation-meadow',
    stars: [[150, 140], [96, 156], [46, 76], [76, 30], [150, 64], [224, 30], [254, 76], [204, 156], [150, 100], [130, 20], [170, 20], [150, 186]],
  },
};
