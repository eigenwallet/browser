const dialog = installDialog();
let trail = ["start"];

function installDialog(): HTMLElement {
  const element = document.getElementById("install");
  if (!element) throw new Error("wizard.js: the page has no #install dialog");
  return element;
}

function show(name: string): void {
  for (const page of dialog.querySelectorAll("[data-page]")) {
    if (!(page instanceof HTMLElement)) throw new Error("wizard.js: a [data-page] is not an HTML element");
    page.hidden = page.dataset.page !== name;
  }
}

function current(): string {
  const name = trail.at(-1);
  if (name === undefined) throw new Error("wizard.js: the trail of pages is empty");
  return name;
}

let first = "start";

export function go(name: string): void {
  first = name;
  trail = [name];
  show(name);
}

dialog.addEventListener("click", (event) => {
  const target = event.target instanceof Element ? event.target.closest("[data-go]") : null;
  if (!(target instanceof HTMLElement)) return;
  event.preventDefault();
  const name = target.dataset.go;
  if (name === undefined) throw new Error("wizard.js: a [data-go] has no value");
  if (name !== "back") trail.push(name);
  else if (trail.length > 1) trail.pop();
  show(current());
});
dialog.addEventListener("toggle", (event) => {
  if (event.newState !== "open") return;
  trail = [first];
  show(first);
});

dialog.addEventListener("click", async (event) => {
  const link = event.target instanceof Element ? event.target.closest("a[data-save]") : null;
  if (!(link instanceof HTMLAnchorElement)) return;
  event.preventDefault();
  const name = link.dataset.save;
  if (name === undefined) throw new Error(`${link.href}: the link has no data-save name`);
  let file: Blob;
  try {
    const response = await fetch(link.href);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    file = await response.blob();
  } catch {
    location.assign(link.href);
    return;
  }
  const save = document.createElement("a");
  save.href = URL.createObjectURL(file);
  save.download = name;
  save.click();
  setTimeout(() => URL.revokeObjectURL(save.href), 60_000);
});
