/* Pure DICOM viewport framing; independent of the UI layout controller. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports) module.exports=api;
  else root.AdenaViewportGeometry=api;
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  // Migrate layout without reinitializing the viewport. Keep manual zoom and the
  // same image coordinate at the center; auto-fit stays auto-fit.
  function resizeView(view, previous, next, image) {
    if (!image || !previous?.width || !previous?.height || !next.width || !next.height) return null;
    const oldFit = Math.min(previous.width / image.columns, previous.height / image.rows);
    const centered = Math.abs(view.panX-(previous.width-image.columns*view.zoom)/2)<0.5 &&
                     Math.abs(view.panY-(previous.height-image.rows*view.zoom)/2)<0.5;
    if (centered && Math.abs(view.zoom-oldFit)<1e-6) {
      const zoom = Math.min(next.width/image.columns, next.height/image.rows);
      return {zoom, panX:(next.width-image.columns*zoom)/2, panY:(next.height-image.rows*zoom)/2};
    }
    return {zoom:view.zoom, panX:view.panX+(next.width-previous.width)/2, panY:view.panY+(next.height-previous.height)/2};
  }
  return {resizeView};
});
