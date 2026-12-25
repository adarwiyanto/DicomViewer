/* Window-side boundary for the presentation engine. Does not own studies,
   database connections, AI sessions, or a renderer lifecycle. */
function attachFullscreenEvents(win) {
  const notify = active => {
    if (!win.isDestroyed() && !win.webContents.isDestroyed())
      win.webContents.send('ui:viewerFullscreenChanged', active);
  };
  win.on('enter-full-screen', () => notify(true));
  win.on('leave-full-screen', () => notify(false));
}
function setWindowFullscreen(win, active, timeoutMs = 2500) {
  if (typeof active !== 'boolean') return Promise.reject(new TypeError('Fullscreen expects a boolean'));
  if (!win || win.isDestroyed()) return Promise.reject(new Error('Viewer window unavailable'));
  if (win.isFullScreen() === active) return Promise.resolve(active);
  return new Promise((resolve, reject) => {
    const eventName = active ? 'enter-full-screen' : 'leave-full-screen';
    let timer, settled = false;
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      win.removeListener(eventName, done);
      win.removeListener('closed', closed);
      if (error) reject(error);
      else resolve(!win.isDestroyed() && win.isFullScreen());
    }
    const done = () => finish();
    const closed = () => finish(new Error('Viewer window closed'));
    win.once(eventName, done);
    win.once('closed', closed);
    timer = setTimeout(done, timeoutMs);
    try { win.setFullScreen(active); } catch (error) { finish(error); }
  });
}
module.exports = {attachFullscreenEvents,setWindowFullscreen};
