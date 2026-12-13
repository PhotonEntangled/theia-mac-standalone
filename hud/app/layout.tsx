import type { Metadata } from "next";
import { Geist, Geist_Mono, Orbitron, Oxanium, Quicksand, Rajdhani } from "next/font/google";
import "./globals.css";
import "./themes.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** Squared aerospace face for HUD titles and readouts. */
const oxanium = Oxanium({
  variable: "--font-hud",
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700"],
});

/**
 * Lettering a look can switch the HUD to (Settings → Appearance → Lettering).
 * Not preloaded: each is fetched only when a look that uses it is chosen.
 */
const rajdhani = Rajdhani({ variable: "--font-tech", subsets: ["latin"], weight: ["400", "500", "600", "700"], preload: false });
const orbitron = Orbitron({ variable: "--font-wide", subsets: ["latin"], weight: ["400", "500", "600", "700"], preload: false });
const quicksand = Quicksand({ variable: "--font-rounded", subsets: ["latin"], weight: ["400", "500", "600", "700"], preload: false });

import { THEIA_ACRONYM, THEIA_TITLE } from "./lib/theiaBranding";

const isOwnerBuild =
  process.env.JARVIS_LOCAL_OWNER_MODE === "true" ||
  process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE === "true";

export const metadata: Metadata = {
  title: isOwnerBuild ? THEIA_TITLE : "Jarvis",
  description: isOwnerBuild ? THEIA_ACRONYM : "Your AI Assistant",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Tag the platform before first paint so CSS can keep content clear
            of the macOS window buttons (see --chrome-left in globals.css). */}
        <script dangerouslySetInnerHTML={{ __html: `
(function() {
  try {
    var e = window.electron;
    if (e && e.isElectron) {
      document.documentElement.setAttribute('data-electron', 'true');
      document.documentElement.setAttribute('data-platform', e.platform || '');
    }
  } catch (_) {}
})();
        ` }} />
        {/* Prevent Next.js HMR from reloading the page on LAN clients.
            Phones/tablets can't establish a WSS connection over a self-signed
            cert. After repeated failures Next.js calls location.reload().
            Fix 1: intercept the WebSocket constructor — HMR gets a fake socket
                   that reports "connected" immediately and never disconnects.
                   Next.js thinks it's live, stops retrying, never reloads.
            Fix 2: block location.reload() as a safety net. */}
        <script dangerouslySetInnerHTML={{ __html: `
(function() {
  var _WS = window.WebSocket;
  window.WebSocket = function(url, protocols) {
    if (typeof url === 'string' && url.indexOf('webpack-hmr') !== -1) {
      var listeners = {};
      var fake = {
        url: url, readyState: 1, bufferedAmount: 0,
        extensions: '', protocol: '', binaryType: 'blob',
        onopen: null, onclose: null, onerror: null, onmessage: null,
        send: function() {},
        close: function() {},
        addEventListener: function(t, fn) {
          if (!listeners[t]) listeners[t] = [];
          listeners[t].push(fn);
        },
        removeEventListener: function(t, fn) {
          if (listeners[t]) listeners[t] = listeners[t].filter(function(f) { return f !== fn; });
        },
        dispatchEvent: function() { return true; }
      };
      setTimeout(function() {
        var e = { type: 'open', target: fake };
        if (typeof fake.onopen === 'function') fake.onopen(e);
        (listeners['open'] || []).forEach(function(fn) { fn(e); });
      }, 50);
      return fake;
    }
    return protocols ? new _WS(url, protocols) : new _WS(url);
  };
  window.WebSocket.prototype = _WS.prototype;
  window.WebSocket.CONNECTING = 0;
  window.WebSocket.OPEN = 1;
  window.WebSocket.CLOSING = 2;
  window.WebSocket.CLOSED = 3;

  location.reload = function() {
    console.warn('[Jarvis] Blocked programmatic location.reload()');
  };
})();
        ` }} />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} ${oxanium.variable} ${rajdhani.variable} ${orbitron.variable} ${quicksand.variable} antialiased`}
      >
        {children}
      </body>
    </html>
  );
}
