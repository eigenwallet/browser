try {
  const mode = localStorage.getItem("moksha-theme");
  if (mode !== null) document.documentElement.dataset.theme = mode;
} catch (error) {
  console.warn("Could not read the theme hint", error);
}
