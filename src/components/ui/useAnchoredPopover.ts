import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { registerOverlayEscape } from "../UiMotion";

export interface AnchoredPopoverCoords {
  top: number;
  left: number;
  width: number;
  maxHeight: number;
  openAbove: boolean;
}

export interface UseAnchoredPopoverOptions {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  popoverRef: RefObject<HTMLElement | null>;
  ignoreOutsideRef?: RefObject<HTMLElement | null>;
  maxWidth?: number;
  minWidth?: number;
  defaultHeight?: number;
  edgeMargin?: number;
  avoidSidebar?: boolean;
  closeOnOutsideScroll?: boolean;
  closeWhenAnchorOffscreen?: boolean;
  menuNavigation?: boolean;
  repositionDeps?: ReadonlyArray<unknown>;
}

const DESKTOP_MD_BREAKPOINT = 768;
const DESKTOP_SIDEBAR_WIDTH = 224;
const FOCUSABLE_IN_POPOVER =
  'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

export function useAnchoredPopover({
  open,
  onClose,
  anchorRef,
  popoverRef,
  ignoreOutsideRef,
  maxWidth = 320,
  minWidth = 200,
  defaultHeight = 200,
  edgeMargin = 12,
  avoidSidebar = false,
  closeOnOutsideScroll = false,
  closeWhenAnchorOffscreen = false,
  menuNavigation = false,
  repositionDeps = [],
}: UseAnchoredPopoverOptions) {
  const [coords, setCoords] = useState<AnchoredPopoverCoords>({
    top: edgeMargin,
    left: edgeMargin,
    width: maxWidth,
    maxHeight: 360,
    openAbove: false,
  });

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const closeAndRestoreFocus = useCallback(() => {
    onCloseRef.current();
    const anchor = anchorRef.current;
    if (anchor && anchor.isConnected) {
      anchor.focus();
    }
  }, [anchorRef]);

  const reposition = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor || typeof window === "undefined") return;
    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    if (closeWhenAnchorOffscreen && (rect.bottom < 0 || rect.top > vh)) {
      onCloseRef.current();
      return;
    }

    const width = Math.min(maxWidth, Math.max(minWidth, vw - edgeMargin * 2));
    const maxHeight = Math.max(140, vh - edgeMargin * 2);
    const popH = Math.min(popoverRef.current?.offsetHeight ?? defaultHeight, maxHeight);

    const minLeft =
      avoidSidebar && vw >= DESKTOP_MD_BREAKPOINT
        ? Math.min(DESKTOP_SIDEBAR_WIDTH, Math.max(edgeMargin, vw - width - edgeMargin))
        : edgeMargin;
    const maxLeft = Math.max(minLeft, vw - width - edgeMargin);
    const desiredLeft = rect.right - width;
    const left = Math.max(minLeft, Math.min(desiredLeft, maxLeft));

    const spaceBelow = vh - rect.bottom - edgeMargin;
    const spaceAbove = rect.top - edgeMargin;
    const openAbove = spaceBelow < popH && spaceAbove > spaceBelow;
    const rawTop = openAbove ? rect.top - popH - 6 : rect.bottom + 6;
    const top = Math.max(edgeMargin, Math.min(rawTop, Math.max(edgeMargin, vh - popH - edgeMargin)));

    setCoords({ top, left, width, maxHeight, openAbove });
  }, [
    anchorRef,
    avoidSidebar,
    closeWhenAnchorOffscreen,
    defaultHeight,
    edgeMargin,
    maxWidth,
    minWidth,
    popoverRef,
  ]);

  // Reposition synchronously on open and when dynamic content dependencies change
  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    const raf = requestAnimationFrame(reposition);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, reposition, ...repositionDeps]);

  // Move initial keyboard focus into the portaled popover/menu when opened
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const pop = popoverRef.current;
      if (!pop) return;
      if (pop.contains(document.activeElement)) return;
      if (menuNavigation) {
        const firstItem = pop.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])');
        (firstItem ?? pop).focus();
        return;
      }
      const auto = pop.querySelector<HTMLElement>("[autofocus]:not([disabled])");
      if (auto) {
        auto.focus();
        return;
      }
      const firstFocusable = pop.querySelector<HTMLElement>(FOCUSABLE_IN_POPOVER);
      (firstFocusable ?? pop).focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open, menuNavigation, popoverRef]);

  // Escape stack, outside click, resize/scroll, and optional role="menu" arrow navigation
  useEffect(() => {
    if (!open) return;
    const unregisterEsc = registerOverlayEscape(closeAndRestoreFocus);

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      if (ignoreOutsideRef?.current?.contains(target)) return;
      onCloseRef.current();
    };

    const onScroll = (e: Event) => {
      if (popoverRef.current && e.target instanceof Node && popoverRef.current.contains(e.target)) {
        return;
      }
      if (closeOnOutsideScroll) {
        onCloseRef.current();
      } else {
        reposition();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const pop = popoverRef.current;
      if (!pop || !pop.contains(document.activeElement)) return;
      if (menuNavigation) {
        const items = Array.from(
          pop.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])')
        );
        if (items.length === 0) return;
        const idx = items.indexOf(document.activeElement as HTMLElement);
        if (e.key === "ArrowDown") {
          e.preventDefault();
          items[(idx + 1 + items.length) % items.length].focus();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          items[(idx - 1 + items.length) % items.length].focus();
        } else if (e.key === "Home") {
          e.preventDefault();
          items[0].focus();
        } else if (e.key === "End") {
          e.preventDefault();
          items[items.length - 1].focus();
        } else if (e.key === "Tab") {
          onCloseRef.current();
        }
      }
    };

    document.addEventListener("mousedown", onMouseDown);
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", onScroll, true);
    if (menuNavigation) {
      window.addEventListener("keydown", onKeyDown);
    }

    return () => {
      unregisterEsc();
      document.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", onScroll, true);
      if (menuNavigation) {
        window.removeEventListener("keydown", onKeyDown);
      }
    };
  }, [
    open,
    anchorRef,
    popoverRef,
    ignoreOutsideRef,
    closeAndRestoreFocus,
    closeOnOutsideScroll,
    menuNavigation,
    reposition,
  ]);

  return { coords, closeAndRestoreFocus, reposition };
}
