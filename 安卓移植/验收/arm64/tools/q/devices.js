(async () => {
  const out = {};
  out.pkPlatformType = typeof window.__pkPlatform;
  out.pkPlatformKeys = window.__pkPlatform ? Object.keys(window.__pkPlatform) : null;
  out.pkBridgeKeys = window.__pkBridge ? Object.keys(window.__pkBridge) : null;
  try {
    out.deviceInfo = await window.Capacitor.Plugins.PagekinPlatform.getDeviceInfo();
  } catch (e) {
    out.deviceInfoError = String(e && e.message || e);
  }
  try {
    out.notificationStatus = await window.Capacitor.Plugins.PagekinPlatform.getNotificationStatus();
  } catch (e) {
    out.notificationStatusError = String(e && e.message || e);
  }
  try {
    out.backHandlerState = await window.Capacitor.Plugins.PagekinPlatform.getBackHandlerState();
  } catch (e) {
    out.backHandlerStateError = String(e && e.message || e);
  }
  try {
    out.taskStatus = await window.Capacitor.Plugins.PagekinPlatform.getTaskStatus();
  } catch (e) {
    out.taskStatusError = String(e && e.message || e);
  }
  try {
    out.updateState = await window.Capacitor.Plugins.PagekinPlatform.getUpdateState();
  } catch (e) {
    out.updateStateError = String(e && e.message || e);
  }
  return out;
})()
