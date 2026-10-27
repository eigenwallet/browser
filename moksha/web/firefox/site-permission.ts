const id = new URLSearchParams(location.search).get("request");
const send = (action: string) =>
  browser.runtime.sendMessage({ type: "moksha-site-decision", id, action });
const element = <T extends HTMLElement = HTMLElement>(elementId: string) =>
  document.getElementById(elementId) as T;
const error = (cause: unknown) => {
  element("error").textContent = String(cause);
};
send("inspect")
  .then((answer) => {
    const { origin, standard } = answer as {
      origin: string;
      standard: boolean;
    };
    element("origin").textContent = origin;
    element("warning").textContent = standard
      ? "This is a standard swap site. Connect only if you opened it yourself."
      : "This is not a standard swap site. Only connect if you trust it.";
  })
  .catch(error);
element("understood").addEventListener("change", (event) => {
  element<HTMLButtonElement>("allow").disabled = !(
    event.target as HTMLInputElement
  ).checked;
});
for (const action of ["allow", "deny"]) {
  element(action).addEventListener("click", () => {
    send(action)
      .then(() => window.close())
      .catch(error);
  });
}
