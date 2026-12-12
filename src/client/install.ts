/**
 * Installing the game as an app. Chrome and other Chromium browsers offer it once (the
 * `beforeinstallprompt` event), and not again after it was dismissed; the event is kept here so the
 * settings card can offer it any time. Safari on iPhone never offers it: there it's Share, then "Add to
 * Home Screen", which the card explains instead.
 */

interface InstallPrompt extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let offer: InstallPrompt | null = null;

/** Starts listening for the browser's install offer (call once, as early as possible). */
export function watchInstall() {
  addEventListener('beforeinstallprompt', (e) => {
    // Kept for the settings card; the browser's own Install in its menu still works.
    e.preventDefault();
    offer = e as InstallPrompt;
  });
  addEventListener('appinstalled', () => (offer = null));
}

/** Whether the game is running as the installed app (not in a browser tab). */
export function installed() {
  return matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
}

/** An iPhone or iPad (iPads say they're Macs, but have touch). */
export function onIOS() {
  return /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
}

/**
 * Asks the browser to install, when it has offered to. Returns null when it hasn't (then the player
 * installs from the browser's own menu), else whether they accepted.
 */
export async function install(): Promise<boolean | null> {
  const o = offer;
  if (!o) return null;
  // An offer can be used only once.
  offer = null;
  await o.prompt();
  return (await o.userChoice).outcome === 'accepted';
}
