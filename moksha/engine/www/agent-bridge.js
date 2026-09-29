const BRIDGE = "http://127.0.0.1:9223";

const find = (testid) => {
  const element = document.querySelector(`[data-testid="${testid}"]`);
  if (!element) throw new Error(`no element with data-testid="${testid}"`);
  return element;
};

function fill(testid, value) {
  const element = find(testid);
  const prototype = Object.getPrototypeOf(element);
  const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;

  if (setter) setter.call(element, value);
  else element.value = value;

  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
  return value;
}

window.__agent = {
  fill,
  click: (testid) => {
    find(testid).click();
    return true;
  },
  text: (testid) => find(testid).innerText,
  value: (testid) => find(testid).value,
  disabled: (testid) => find(testid).disabled,
  testids: () =>
    [...document.querySelectorAll("[data-testid]")].map(
      (e) => e.dataset.testid,
    ),
  log: () => find("log-pane").innerText,
};

async function poll() {
  for (;;) {
    try {
      const response = await fetch(`${BRIDGE}/cmd`, { cache: "no-store" });
      const job = await response.json();

      if (job && job.id) {
        let result;
        try {
          result = { id: job.id, ok: true, value: await (0, eval)(job.js) };
        } catch (err) {
          result = { id: job.id, ok: false, value: String(err) };
        }
        await fetch(`${BRIDGE}/result`, {
          method: "POST",
          body: JSON.stringify(result),
        });
        continue;
      }
    } catch {
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
}

poll();
