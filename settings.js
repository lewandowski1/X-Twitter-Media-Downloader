// The button's settings, chosen in the toolbar panel (popup.js) and used on X (content.js). They're kept
// in the browser's sync storage, so they follow the browser's own sync between the user's devices.
(() => {
  const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  const SHOW = ['hover', 'always']; // only while the pointer is on the video, or all the time

  globalThis.PMS_SETTINGS = {
    KEY: 'settings',
    CORNERS,
    SHOW,
    normalize: (saved) => ({
      corner: CORNERS.includes(saved?.corner) ? saved.corner : 'top-left',
      show: SHOW.includes(saved?.show) ? saved.show : 'hover',
    }),
  };
})();
