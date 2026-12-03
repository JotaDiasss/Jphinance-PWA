// Use the same minimum width as the macOS sidebar. The viewport can change
// when an iPad rotates or a desktop user resizes the browser.
const desktopQuery = '(min-width: 980px)';

export const isDesktopLayout = () => window.matchMedia(desktopQuery).matches;

export function subscribeDesktopLayout(listener: () => void) {
  const query = window.matchMedia(desktopQuery);
  query.addEventListener('change', listener);
  return () => query.removeEventListener('change', listener);
}
