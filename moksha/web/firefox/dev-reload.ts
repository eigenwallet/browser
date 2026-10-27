async function openDevelopmentWallet() {
  const url = browser.runtime.getURL("index.html");
  const tabs = await browser.tabs.query({ url });
  if (tabs.length === 0) {
    await browser.tabs.create({ url });
    return;
  }
  await Promise.all(tabs.map((tab) => browser.tabs.reload(tab.id)));
}

void openDevelopmentWallet().catch(console.error);
