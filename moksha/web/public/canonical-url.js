if (
  (location.protocol === "https:" || location.protocol === "http:") &&
  !location.pathname.endsWith("/") &&
  !location.pathname.endsWith("/index.html")
) {
  location.replace(location.pathname + "/" + location.search + location.hash);
}
