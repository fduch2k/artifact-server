/**
 * Run inside the artifact's srcdoc sandbox. Its injected content-domain base
 * is needed for resources, but it would also resolve fragment-only links
 * against the content host, a navigation the frame's CSP blocks. Re-target
 * those links at this document's own `about:srcdoc` URL so the browser
 * performs a real same-document fragment navigation: it scrolls natively,
 * applies `:target`, records history, and fires `hashchange` for hash routers.
 * The URL is made absolute against `document.URL` because every relative
 * `location` and `history` URL would resolve against the injected base.
 *
 * Since @plannotator/ui 0.67 the viewer's bridge cancels every followed `#`
 * link on the way down, before the page's own handlers, and only scrolls to
 * the element it names (ADR 0146). This keeps the page's side of the bargain:
 * the bridge sees such a click as already taken and leaves it alone, the
 * page's handlers then see its true state, and a page that cancels the click
 * keeps it. The bridge still pins what it would pin: a click with a modifier,
 * the trailing click of a drag that selected text, and a bare `#` in Annotate.
 *
 * Any other link is handled the same way and for the same reason, so a menu or
 * a client-side router that cancels the click keeps it. A followed one is
 * handed to the viewer's link guard, which passes it on to Review only while a
 * person's click on that very link is being dispatched.
 *
 * This function is serialized into an inline script and must be self-contained.
 */
export function installPageLinks(): void {
  /** The only way out of this frame for a link; @plannotator/ui defines it. */
  interface LinkGuard {
    follow: (kind: "link", message: {readonly href: string}) => boolean;
  }
  // SAFETY: the viewer defines this frozen, non-configurable property in the
  // document's first script, before any page script could; it is absent only
  // when the viewer has no guard, and then links stay where they are.
  const guard = Reflect.get(window, "__plannotatorLinkGuard") as LinkGuard | undefined;
  /** Clicks taken here, each with what its link asks for. */
  const taken = new WeakMap<Event, string>();

  const follow = (event: Event): void => {
    const href = taken.get(event);
    if (href === undefined) return;
    if (href.startsWith("#")) {
      // Same document URL with only the fragment replaced: the browser treats
      // it as a fragment navigation, so missing or malformed targets stay here.
      window.location.href = new URL(href, document.URL).href;
    } else {
      guard?.follow("link", {href});
    }
  };

  // The window hears every click first. While the event is on its way through
  // the document's own listeners, where the bridge sits, it reads as cancelled.
  window.addEventListener("click", (event: MouseEvent): void => {
    if (
      event.defaultPrevented || event.button !== 0 || event.altKey
      || event.ctrlKey || event.metaKey || event.shiftKey
    ) return;
    const selection = window.getSelection();
    if (selection !== null && !selection.isCollapsed) return;
    const element = event.target;
    if (!(element instanceof Element)) return;
    const link = element.closest("a[href]");
    if (!(link instanceof HTMLAnchorElement) || link.hasAttribute("download")) return;
    const href = link.getAttribute("href")?.trim() ?? "";
    // A link that goes nowhere is the page's button; the bridge may pin it.
    if (href === "" || /^javascript:/iu.test(href)) return;
    if (href.startsWith("#")) {
      const target = link.getAttribute("target")
        ?? document.querySelector("base[target]")?.getAttribute("target")
        ?? "";
      if (target !== "" && target.toLowerCase() !== "_self") return;
    }
    taken.set(event, href);
    Object.defineProperty(event, "defaultPrevented", {configurable: true, value: true});
  }, true);

  // The root element comes right after the document: the page takes over here.
  document.documentElement.addEventListener("click", (event: MouseEvent): void => {
    if (!taken.has(event)) return;
    Reflect.deleteProperty(event, "defaultPrevented");

    // A page handler that stops the click hides it from the last listener
    // below, and the browser would then leave for the content host. Hold the
    // default, and follow the link afterwards unless the page also cancels it.
    let held = false;
    const holdDefault = (): void => {
      if (held || event.defaultPrevented) return;
      held = true;
      event.preventDefault();
      let canceled = false;
      event.preventDefault = (): void => {
        canceled = true;
      };
      // After the handler that stopped the click, but still during the click:
      // the guard follows nothing later.
      queueMicrotask(() => {
        if (!canceled) follow(event);
      });
    };
    const stop = event.stopPropagation.bind(event);
    const stopImmediately = event.stopImmediatePropagation.bind(event);
    event.stopPropagation = (): void => {
      stop();
      holdDefault();
    };
    event.stopImmediatePropagation = (): void => {
      stopImmediately();
      holdDefault();
    };
  }, true);

  window.addEventListener("click", (event: MouseEvent): void => {
    if (!taken.has(event) || event.defaultPrevented) return;
    event.preventDefault();
    follow(event);
  });
}
