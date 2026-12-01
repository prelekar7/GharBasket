import { Suspense } from "react";
import { linkButton, PublicFooter, PublicHeader } from "@/components/public/Chrome.jsx";
import { getLatestAndroid } from "@/lib/app-release-cache.js";
import { APP_URL, fill, pickLang } from "@/lib/public-lang.js";
import { CERT_SHA256, COPY } from "./copy.js";

export const metadata = {
  title: { absolute: "Download the App · GharBasket" },
  description:
    "Download GharBasket for Android, or use the web app on an iPhone or computer. Install steps in English, Hindi and Marathi.",
  alternates: {
    canonical: "/download",
    languages: { en: "/download", hi: "/download?lang=hi", mr: "/download?lang=mr" },
  },
  robots: { index: true, follow: true },
};

const LANGS = /** @type {const} */ ([
  ["en", "English"],
  ["hi", "हिन्दी"],
  ["mr", "मराठी"],
]);

/** @param {string | string[] | undefined} param @returns {Promise<"en" | "hi" | "mr">} */
async function pageLang(param) {
  const value = Array.isArray(param) ? param[0] : param;
  return value === "mr" ? "mr" : pickLang(value);
}

/** @param {{ searchParams: Promise<{ lang?: string }> }} props */
async function Download({ searchParams }) {
  const lang = await pageLang((await searchParams).lang);
  const t = COPY[lang];
  const apk = await getLatestAndroid();
  const size = (apk.sizeBytes / 1_000_000).toFixed(0);

  return (
    <>
      <PublicHeader>
        <nav aria-label="Language" className="flex gap-3 text-sm leading-5">
          {LANGS.map(([code, name]) => (
            <a
              key={code}
              href={`?lang=${code}`}
              hrefLang={code}
              lang={code}
              aria-current={lang === code ? "true" : undefined}
              className={lang === code ? "font-bold text-fg no-underline" : "text-link"}
            >
              {name}
            </a>
          ))}
        </nav>
      </PublicHeader>
      <main
        id="content"
        lang={lang}
        className="mx-auto flex w-full max-w-[520px] flex-1 flex-col gap-6 px-4 py-6 text-[17px] leading-[26px]"
      >
        <div className="flex flex-col gap-1">
          <h1 className="font-display text-[30px] leading-9 font-semibold">{t.title}</h1>
          <p className="text-fg-secondary">{t.lead}</p>
        </div>

        <section aria-labelledby="android" className="flex flex-col gap-3">
          <h2 id="android" className="text-[21px] leading-7 font-bold">
            {t.androidTitle}
          </h2>
          <a
            href="/download/android"
            className={`${linkButton.base} ${linkButton.primary} ${linkButton.lg} w-full`}
          >
            {t.androidButton}
          </a>
          <p className="text-center text-[15px] leading-[22px] text-fg-secondary">
            {fill(t.androidMeta, { version: apk.version, size })}
          </p>
          <h3 className="mt-2 font-bold">{t.stepsTitle}</h3>
          <ol>
            {t.steps.map((step, i) => (
              <li key={step} className="flex items-start gap-3 border-b border-line py-2.5">
                <span
                  aria-hidden
                  className="grid size-7 flex-none place-items-center rounded-full bg-accent text-sm font-bold text-on-accent"
                >
                  {i + 1}
                </span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
          <p className="rounded-sm bg-accent-soft px-4 py-3 text-[15px] leading-[22px]">
            {t.protect}
          </p>
          <p className="text-[15px] leading-[22px] text-fg-secondary">{t.update}</p>
        </section>

        <section aria-labelledby="other" className="flex flex-col gap-3 border-t border-line pt-6">
          <h2 id="other" className="text-[21px] leading-7 font-bold">
            {t.otherTitle}
          </h2>
          <p>{t.otherBody}</p>
          <a
            href={APP_URL}
            className={`${linkButton.base} ${linkButton.secondary} ${linkButton.lg} w-full`}
          >
            {t.otherButton}
          </a>
          <p className="text-[15px] leading-[22px] text-fg-secondary">{t.iphoneTip}</p>
        </section>

        <section className="flex flex-col gap-1 border-t border-line pt-4 text-[13px] leading-5 text-fg-secondary">
          <p>{t.safety}</p>
          <p>
            {t.certificate}: <code className="break-all font-mono text-[12px]">{CERT_SHA256}</code>
          </p>
        </section>
      </main>
      <PublicFooter lang={lang === "hi" ? "hi" : "en"} />
    </>
  );
}

function Loading() {
  return (
    <>
      <PublicHeader />
      <div
        aria-hidden
        className="mx-auto flex w-full max-w-[520px] flex-1 flex-col gap-4 px-4 py-6"
      >
        <div className="h-20 animate-pulse rounded-md bg-surface" />
        <div className="h-14 animate-pulse rounded-md bg-surface" />
        <div className="h-64 animate-pulse rounded-md bg-surface" />
      </div>
    </>
  );
}

/**
 * The app download page (gharbasket.co.in/download): the newest Android APK (lib/app-release.js,
 * through the permanent link /download/android) with install steps, and the web app for iPhones and
 * computers. One link to share for every version. English, Hindi or Marathi.
 * @param {{ searchParams: Promise<{ lang?: string }> }} props
 */
export default function DownloadPage({ searchParams }) {
  return (
    <Suspense fallback={<Loading />}>
      <Download searchParams={searchParams} />
    </Suspense>
  );
}
