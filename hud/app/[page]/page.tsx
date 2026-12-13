/**
 * Deep links for Jarvis pages. /homeassistant, /news, /calendar, …
 * all render the same shell as `/`; the pathname picks the overlay.
 *
 * Real Next routes (/desktop-overlay) stay more specific
 * and are not captured here.
 */
export { default } from '../page';
