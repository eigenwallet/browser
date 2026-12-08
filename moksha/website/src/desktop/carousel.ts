const INTERVAL_MS = 5000;

function htmlElement(node: Element): HTMLElement {
  if (!(node instanceof HTMLElement)) throw new Error(`carousel.js: <${node.localName}> is not an HTML element`);
  return node;
}

function carousel(root: HTMLElement): void {
  const slides = [...root.querySelectorAll(".slides > figure")].map(htmlElement);
  const dots = [...root.querySelectorAll(".dots button")];
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let current = 0;
  let hovered = false;
  let focused = false;
  let timer: number | undefined;

  function show(index: number): void {
    current = (index + slides.length) % slides.length;
    slides.forEach((slide, i) => {
      slide.classList.toggle("on", i === current);
      slide.inert = i !== current;
    });
    dots.forEach((dot, i) => dot.setAttribute("aria-current", String(i === current)));
  }

  function restart(): void {
    clearInterval(timer);
    if (still.matches) return;
    timer = setInterval(() => {
      if (!hovered && !focused) show(current + 1);
    }, INTERVAL_MS);
  }

  for (const button of root.querySelectorAll("button[data-step]")) {
    const step = Number(button.getAttribute("data-step"));
    if (!Number.isInteger(step)) throw new Error(`carousel.js: data-step="${button.getAttribute("data-step")}" is not a whole number`);
    button.addEventListener("click", () => {
      show(current + step);
      restart();
    });
  }
  dots.forEach((dot, i) =>
    dot.addEventListener("click", () => {
      show(i);
      restart();
    }),
  );
  root.addEventListener("pointerenter", () => (hovered = true));
  root.addEventListener("pointerleave", () => (hovered = false));
  root.addEventListener("focusin", (event) => (focused = event.target instanceof Element && event.target.matches(":focus-visible")));
  root.addEventListener("focusout", () => (focused = false));
  still.addEventListener("change", restart);

  root.classList.add("live");
  show(0);
  restart();
}

for (const root of document.querySelectorAll(".carousel")) carousel(htmlElement(root));
