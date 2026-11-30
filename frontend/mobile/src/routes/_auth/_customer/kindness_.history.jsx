import { Button, EmptyState, GullakCoin, IconButton, Skeleton } from "@gharbasket/ui";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useTranslation } from "react-i18next";
import { ScreenError } from "@/components/ScreenError.jsx";
import { pointsDetail, pointsLabel } from "@/features/billing/points.js";
import { useKindnessEntries } from "@/features/billing/queries.js";

/** Kindness points history: what filled and emptied the gullak, newest first (M5 §3.6). */
// @ts-expect-error route paths are untyped in JavaScript (router plugin disableTypes)
export const Route = createFileRoute("/_auth/_customer/kindness_/history")({
  component: KindnessHistory,
});

function KindnessHistory() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const lang = i18n.resolvedLanguage ?? "en-IN";
  const entries = useKindnessEntries();
  const rows = entries.data?.pages.flatMap((p) => p.items) ?? [];

  return (
    <div className="flex flex-col gap-4">
      <header className="-ml-3 flex items-center gap-1">
        <IconButton
          label={t("onboarding.back")}
          variant="quiet"
          onPress={() => router.history.back()}
        >
          <ArrowLeftIcon size={24} />
        </IconButton>
        <h1 className="font-display text-[28px] leading-[34px] font-semibold">
          {t("kindness.entries.title")}
        </h1>
      </header>
      {entries.isPending ? (
        <Skeleton lines={6} />
      ) : entries.isError ? (
        <ScreenError onRetry={() => entries.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState
          illustration={<GullakCoin className="h-auto w-28" />}
          title={t("kindness.entries.emptyTitle")}
          body={t("kindness.entries.emptyBody")}
        />
      ) : (
        <>
          <p className="text-sm leading-[22px] text-fg-secondary">{t("kindness.entries.note")}</p>
          <ul aria-label={t("kindness.entries.title")}>
            {rows.map((e) => (
              <li
                key={e.id}
                className="flex items-baseline justify-between gap-3 border-b border-line py-2.5"
              >
                <div className="flex flex-col">
                  <span>{pointsLabel(t, e)}</span>
                  <span className="text-sm leading-5 text-fg-secondary">
                    {pointsDetail(t, e, lang)}
                  </span>
                </div>
                <strong className={`tabular-nums ${e.points < 0 ? "text-fg-secondary" : ""}`}>
                  {e.points > 0 ? "+" : "−"}
                  {Math.abs(e.points)}
                </strong>
              </li>
            ))}
          </ul>
          {entries.hasNextPage && (
            <Button
              variant="secondary"
              block
              isPending={entries.isFetchingNextPage}
              onPress={() => entries.fetchNextPage()}
            >
              {t("kindness.entries.more")}
            </Button>
          )}
        </>
      )}
    </div>
  );
}
