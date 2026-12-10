"use client";
import {
  useEffect,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";

export function useNavigationDrawer(
  open: boolean,
  setOpen: Dispatch<SetStateAction<boolean>>,
  drawer: RefObject<HTMLElement | null>,
) {
  useEffect(() => {
    const mobile = window.matchMedia("(max-width: 760px)");
    if (!open || !mobile.matches) return;
    const panel = drawer.current;
    if (!panel) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const controls = () =>
      Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), select:not([disabled]), [tabindex="0"]',
        ),
      ).filter((element) => element.getClientRects().length > 0);
    const frame = requestAnimationFrame(() => controls()[0]?.focus());
    // A drawer moving from visibility:hidden may not accept focus on its first frame.
    const focusFallback = window.setTimeout(() => {
      if (!panel.contains(document.activeElement)) controls()[0]?.focus();
    }, 230);
    function keydown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
      }
      if (event.key !== "Tab") return;
      const items = controls(),
        first = items[0],
        last = items.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }
    document.addEventListener("keydown", keydown);
    const resize = () => {
      if (!mobile.matches) setOpen(false);
    };
    mobile.addEventListener("change", resize);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(focusFallback);
      document.body.style.overflow = overflow;
      document.removeEventListener("keydown", keydown);
      mobile.removeEventListener("change", resize);
      if (previous?.isConnected) previous.focus();
    };
  }, [open, setOpen, drawer]);
}
