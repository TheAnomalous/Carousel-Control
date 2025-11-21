// Create the context menu item when installed
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: "zoom-image",
    title: "Carousel Control: Full Screen",
    contexts: ["image", "page", "all"] 
  });
});

// Listen for the click
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === "zoom-image") {
    // CRITICAL CHANGE: Send message ONLY to the specific frame where user clicked
    // If we don't specify frameId, it sends to the top frame (which has no images)
    chrome.tabs.sendMessage(
      tab.id, 
      { action: "openModal" }, 
      { frameId: info.frameId }
    );
  }
});