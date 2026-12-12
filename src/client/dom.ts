import type { GoalKind } from '../logic/game';
import { COLOR_NAMES } from '../logic/levels';

/** Small page helpers shared by the solo screens (main.ts) and the two-player ones. */
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export const art = (name: string) => `art/${name}.svg`;

/** Text made safe to put in a card's HTML. */
export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const goalIcon = (g: GoalKind) =>
  g.type === 'gem' ? art(`tile-${COLOR_NAMES[g.color]}`) : art(g.type);

/** A goal counter: its piece and a count (`.n`). */
export const goalChip = (kind: GoalKind, label: string | number) =>
  `<div class="goal"><img src="${goalIcon(kind)}" alt=""><span class="n outline">${label}</span></div>`;
