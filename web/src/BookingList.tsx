import { useId, useState } from "react";
import type { Booking, BookingPage } from "./api.ts";
import { formatDate, formatTime } from "./dates.ts";
import { t } from "./i18n.ts";

interface Props {
  pages: BookingPage[];
  bookings: Booking[];
  onOpen(page: BookingPage): void;
  onNew(): void;
  /** Approves or declines a pending booking; rejects if that failed. */
  onDecide(booking: Booking, approve: boolean): Promise<void>;
}

/**
 * The sidebar's booking pages (#19): each page (Off when turned off) with
 * a button to copy its link, the requests waiting for approval with
 * Approve and Decline, and a button for a new page.
 */
export function BookingList({ pages, bookings, onOpen, onNew, onDecide }: Props) {
  const headingId = useId();
  const requestsId = useId();
  const [note, setNote] = useState<string | null>(null);
  const pending = bookings.filter((b) => b.status === "pending");

  async function copy(page: BookingPage) {
    try {
      await navigator.clipboard.writeText(page.url);
      setNote(t("booking.copied"));
    } catch {
      setNote(t("booking.copyFailed", { url: page.url }));
    }
  }

  async function decide(booking: Booking, approve: boolean) {
    setNote(null);
    try {
      await onDecide(booking, approve);
    } catch {
      setNote(t("booking.decideFailed"));
    }
  }

  return (
    <section className="calendar-list booking-list" aria-labelledby={headingId}>
      <h2 id={headingId}>{t("booking.heading")}</h2>
      {pages.length > 0 && (
        <ul>
          {pages.map((page) => (
            <li key={page.id}>
              <button type="button" className="link calendar-name" onClick={() => onOpen(page)} aria-label={t("booking.edit", { title: page.title })}>
                {page.title}
              </button>
              {!page.enabled && <span className="booking-off">{t("booking.off")}</span>}
              <button type="button" className="icon" onClick={() => copy(page)} aria-label={t("booking.copyLink", { title: page.title })}>
                ⧉
              </button>
            </li>
          ))}
        </ul>
      )}
      {pending.length > 0 && (
        <>
          <h3 id={requestsId}>{t("booking.requests")}</h3>
          <ul aria-labelledby={requestsId} className="booking-requests">
            {pending.map((b) => {
              const when = `${formatDate(new Date(b.start), { weekday: "short", month: "short", day: "numeric" })} ${formatTime(new Date(b.start))}`;
              return (
                <li key={b.id}>
                  <span className="booking-request">
                    {t("booking.request", { name: b.name, when })}
                    <span className="booking-page-title">{b.pageTitle}</span>
                  </span>
                  <span className="booking-actions">
                    <button type="button" onClick={() => decide(b, true)} aria-label={t("booking.approveRequest", { name: b.name })}>
                      {t("booking.approve")}
                    </button>
                    <button type="button" onClick={() => decide(b, false)} aria-label={t("booking.declineRequest", { name: b.name })}>
                      {t("booking.decline")}
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {note && (
        <p className="booking-note" role="status">
          {note}
        </p>
      )}
      <button type="button" onClick={onNew}>
        {t("booking.new")}
      </button>
    </section>
  );
}
