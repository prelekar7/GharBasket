import { Button, EmptyState, IconButton, Skeleton, toast } from "@gharbasket/ui";
import { ArrowLeftIcon, GearSixIcon } from "@phosphor-icons/react";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ScreenError } from "@/components/ScreenError.jsx";
import { PrefsSheet } from "@/features/notifications/PrefsSheet.jsx";
import { useInbox, useMarkAllRead, useMarkRead } from "@/features/notifications/queries.js";
import { clockTime, istClock, shortDate } from "@/features/subscriptions/format.js";

/** Notifications: the in-app inbox and what you want to hear about, where (M11 screens). */
// @ts-expect-error route paths are untyped in JavaScript (router plugin disableTypes)
export const Route = createFileRoute("/_auth/_customer/notifications")({
  component: Notifications,
});

function Notifications() {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? "en-IN";
  const router = useRouter();
  const navigate = useNavigate();
  const inbox = useInbox(lang);
  const markRead = useMarkRead();
  const markAll = useMarkAllRead();
  const [settings, setSettings] = useState(false);

  return (
    <div className="flex flex-col gap-4">
      <header className="-ml-3 flex items-center justify-between gap-1">
        <div className="flex items-center gap-1">
          <IconButton
            label={t("onboarding.back")}
            variant="quiet"
            onPress={() => router.history.back()}
          >
            <ArrowLeftIcon size={24} />
          </IconButton>
          <h1 className="font-display text-[28px] leading-[34px] font-semibold">
            {t("notif.title")}
          </h1>
        </div>
        <IconButton label={t("notif.settings")} variant="quiet" onPress={() => setSettings(true)}>
          <GearSixIcon size={24} />
        </IconButton>
      </header>
      {inbox.isPending ? (
        <Skeleton lines={6} />
      ) : inbox.isError || !inbox.data ? (
        <ScreenError onRetry={() => inbox.refetch()} />
      ) : inbox.data.items.length === 0 ? (
        <EmptyState title={t("notif.emptyTitle")} body={t("notif.emptyBody")} />
      ) : (
        <>
          {inbox.data.unread > 0 && (
            <div className="-mb-2 flex justify-end">
              <Button
                variant="quiet"
                onPress={() =>
                  markAll.mutate(undefined, { onError: () => toast(t("notif.markAllFailed")) })
                }
              >
                {t("notif.markAll")}
              </Button>
            </div>
          )}
          <ul>
            {inbox.data.items.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => {
                    if (!m.read_at) markRead.mutate(m.id);
                    // A message may carry no app route (link is null): it only gets marked read.
                    if (m.link) navigate({ to: m.link });
                  }}
                  className="flex w-full gap-3 border-b border-line py-3 text-left outline-none focus-visible:shadow-focus"
                >
                  <span
                    aria-hidden
                    className={`mt-2 size-2 shrink-0 rounded-full ${m.read_at ? "bg-transparent" : "bg-primary"}`}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className={m.read_at ? "" : "font-semibold"}>
                      {m.title}
                      {!m.read_at && <span className="sr-only"> · {t("notif.unread")}</span>}
                    </span>
                    <span className="text-sm leading-5 text-fg-secondary">{m.body}</span>
                    <span className="text-xs leading-[18px] text-fg-secondary">
                      {shortDate(m.created_at.slice(0, 10), lang)} ·{" "}
                      {clockTime(istClock(m.created_at), lang)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <PrefsSheet open={settings} onClose={() => setSettings(false)} />
    </div>
  );
}
