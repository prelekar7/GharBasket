"use client";

import { useSyncExternalStore } from "react";
import { linkButton } from "./Chrome.jsx";

/** @typedef {"android" | "ios" | "other"} Platform */

/** @returns {Platform} */
function detect() {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return "android";
  // iPadOS reports itself as a Mac; a touch screen gives it away.
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1))
    return "ios";
  return "other";
}
const subscribe = () => () => {};
/** @returns {Platform | null} null on the server and during hydration */
const serverPlatform = () => null;

/** @param {{ step: number, children: import("react").ReactNode }} props */
function Step({ step, children }) {
  return (
    <li className="flex items-start gap-3 py-1.5">
      <span
        aria-hidden
        className="grid size-7 flex-none place-items-center rounded-full bg-accent text-sm font-bold text-on-accent"
      >
        {step}
      </span>
      <span>{children}</span>
    </li>
  );
}

/** The Android steps after tapping the download button. */
function AndroidSteps() {
  return (
    <ol className="m-0 flex flex-col p-0 text-base leading-6">
      <Step step={1}>Tap the button. GharBasket.apk downloads.</Step>
      <Step step={2}>Open it from the notification or your Downloads, then tap Install.</Step>
      <Step step={3}>
        If your phone asks, allow your browser to install apps. If Play Protect warns, tap More
        details → Install anyway (we are not on the Play Store yet).
      </Step>
    </ol>
  );
}

/** Adding the web app to an iPhone's home screen: it then opens full screen, like an app. */
function IosSteps() {
  return (
    <ol className="m-0 flex flex-col p-0 text-base leading-6">
      <Step step={1}>Tap the button to open GharBasket in Safari.</Step>
      <Step step={2}>
        Tap Share{" "}
        <svg
          role="img"
          aria-label="(the square with an arrow)"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          className="inline align-[-3px]"
        >
          <path d="M12 3v12M7 8l5-5 5 5M5 12v8h14v-8" />
        </svg>{" "}
        at the bottom of the screen.
      </Step>
      <Step step={3}>Choose Add to Home Screen, then Add. GharBasket now has its own icon.</Step>
    </ol>
  );
}

/**
 * The homepage's "get the app" block: on an Android phone a button that downloads the APK at once
 * (/download/android, the newest release); on an iPhone the web app with the steps to add it to the
 * home screen (no App Store yet); on a computer the web app, with both phone options below. The
 * server renders the computer version and the phone's own version replaces it after hydration.
 * @param {{ appUrl: string, version: string, sizeMb: string }} props
 */
export function GetTheApp({ appUrl, version, sizeMb }) {
  const platform = useSyncExternalStore(subscribe, detect, serverPlatform);
  const big = `${linkButton.base} ${linkButton.primary} ${linkButton.lg}`;

  if (platform === "android")
    return (
      <div id="get-app" className="flex scroll-mt-6 flex-col gap-3">
        <a href="/download/android" className={`${big} w-full min-[900px]:w-auto`}>
          Download the Android app
        </a>
        <p className="m-0 text-sm leading-5 text-fg-secondary">
          Version {version} · {sizeMb} MB · Android 7 or newer ·{" "}
          <a href={appUrl} className="text-link">
            or use it in your browser
          </a>
        </p>
        <AndroidSteps />
      </div>
    );

  if (platform === "ios")
    return (
      <div id="get-app" className="flex scroll-mt-6 flex-col gap-3">
        <a href={appUrl} className={`${big} w-full min-[900px]:w-auto`}>
          Add GharBasket to your Home Screen
        </a>
        <IosSteps />
        <p className="m-0 text-sm leading-5 text-fg-secondary">
          Opened this from WhatsApp or Instagram? Tap ⋯ and choose Open in Safari first.
        </p>
      </div>
    );

  return (
    <div id="get-app" className="flex scroll-mt-6 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <a href={appUrl} className={big}>
          Open the app
        </a>
        <a href="#societies" className="font-semibold text-fg">
          Got a link from a neighbour?
        </a>
      </div>
      <details className="rounded-md bg-surface px-4 py-3 text-base leading-6">
        <summary className="cursor-pointer font-semibold">On your phone</summary>
        <div className="mt-3 flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <strong>Android</strong>
            <a href="/download/android" className={`${linkButton.base} ${linkButton.secondary}`}>
              Download the Android app ({sizeMb} MB, version {version})
            </a>
            <AndroidSteps />
          </div>
          <div className="flex flex-col gap-2">
            <strong>iPhone</strong>
            <IosSteps />
          </div>
        </div>
      </details>
    </div>
  );
}
