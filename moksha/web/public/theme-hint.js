try {
  const mode = localStorage.getItem("moksha-theme");
  if (mode !== null) document.documentElement.dataset.theme = mode;
  const desk = localStorage.getItem("moksha-desk");
  if (desk !== null)
    document.documentElement.style.setProperty("--moksha-desk", desk);
} catch (error) {
  console.warn("Could not read the theme hint", error);
}
