"use client";

import { useEffect, type RefObject } from "react";
import { trackLearningEvent } from "@/features/analytics/tracker";
import { courseRequest } from "./client";

/** Observe the rendered reader, including retained views and chapter leaves. */
export function useNoteReadObservation({
  courseId,
  learnerId,
  noteId,
  enabled,
  root,
}: {
  courseId: string;
  learnerId: string;
  noteId: string;
  enabled: boolean;
  root: RefObject<HTMLElement | null>;
}) {
  useEffect(() => {
    const element = root.current;
    if (!enabled || !learnerId || !element) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let midnight: ReturnType<typeof setTimeout> | undefined;
    let intersecting = typeof IntersectionObserver === "undefined";
    let deliveredDay = "";
    let pending = false;
    const day = () =>
      new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    const visible = () =>
      document.visibilityState !== "hidden" &&
      intersecting &&
      !element.closest('[hidden], [aria-hidden="true"], [inert]') &&
      element.getClientRects().length > 0;
    const schedule = () => {
      clearTimeout(timer);
      if (!visible() || pending || deliveredDay === day()) return;
      timer = setTimeout(() => {
        if (!visible() || controller.signal.aborted) return;
        const observedDay = day();
        pending = true;
        void courseRequest(
          courseId,
          `notes/${noteId}/read`,
          {},
          undefined,
          learnerId,
          controller.signal,
        )
          .then(() => {
            if (controller.signal.aborted) return;
            deliveredDay = observedDay;
            trackLearningEvent(
              "note_read",
              `${learnerId}:${noteId}:${observedDay}`,
            );
            // A reader left open across Shanghai midnight can contribute on both days.
            const nextDay =
              (Math.floor((Date.now() + 8 * 3600000) / 86400000) + 1) *
                86400000 -
              8 * 3600000;
            midnight = setTimeout(
              schedule,
              Math.max(1000, nextDay - Date.now()),
            );
          })
          .catch(() => {
            /* Observation is best effort and can retry on visibility changes. */
          })
          .finally(() => {
            pending = false;
          });
      }, 1000);
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver((entries) => {
            intersecting = entries.some((entry) => entry.isIntersecting);
            schedule();
          });
    observer?.observe(element);
    const mutations = new MutationObserver(schedule);
    for (
      let parent: HTMLElement | null = element;
      parent;
      parent = parent.parentElement
    )
      mutations.observe(parent, {
        attributes: true,
        attributeFilter: ["hidden", "aria-hidden", "inert", "style", "class"],
      });
    document.addEventListener("visibilitychange", schedule);
    schedule();
    return () => {
      controller.abort();
      clearTimeout(timer);
      clearTimeout(midnight);
      observer?.disconnect();
      mutations.disconnect();
      document.removeEventListener("visibilitychange", schedule);
    };
  }, [courseId, learnerId, noteId, enabled, root]);
}
