const id = new URLSearchParams(location.search).get("request");
const send = (action) =>
  browser.runtime.sendMessage({ type: "moksha-site-decision", id, action });
const error = (cause) => {
  document.getElementById("error").textContent = String(cause);
};
send("inspect")
  .then(({ origin, standard }) => {
    document.getElementById("origin").textContent = origin;
    document.getElementById("warning").textContent = standard
      ? "This is a standard swap site. Connect only if you opened it yourself."
      : "This is not a standard swap site. Only connect if you trust it.";
  })
  .catch(error);
document.getElementById("understood").addEventListener("change", (event) => {
  document.getElementById("allow").disabled = !event.target.checked;
});
for (const action of ["allow", "deny"]) {
  document.getElementById(action).addEventListener("click", () => {
    send(action)
      .then(() => window.close())
      .catch(error);
  });
}
