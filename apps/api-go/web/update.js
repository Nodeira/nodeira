// Bypass a stale cached entry page without clearing local data or credentials.
async function update() {
  if (!navigator.serviceWorker) return location.replace("/");
  const registration = await navigator.serviceWorker.register("/worker.js",{updateViaCache:"none"});
  await registration.update();
  const deadline = Date.now()+30000;
  while (Date.now()<deadline) {
    if (registration.active?.state==="activated" && !registration.installing && !registration.waiting) {
      const response = await fetch("/app.js",{cache:"no-store"});
      if (response.ok && response.headers.get("X-Nodeira-Build")===document.documentElement.dataset.build)
        return location.replace("/");
    }
    await new Promise(resolve=>setTimeout(resolve,300));
  }
  throw Error("Update not ready");
}
update().catch(()=>{
  document.querySelector("[role=status]").textContent =
    "Could not verify the update. Check your connection and reload this page. Your local notes are still on this device.";
});
