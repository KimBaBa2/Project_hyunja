// Shared by the server and phones. Use CSS pixels and integer snapshot positions
// on both sides, never the display's pixel ratio or interpolated sprite positions.
globalThis.phoneView = {
  // Allow round-off at an exact canvas or spatial cell boundary.
  top:58, bottom:46, closeRange:103, epsilon:1e-7,
  scale(width,height,nearest) {
    return Math.max(.2,Math.min(width-52,height-148)/(2*(Math.max(this.closeRange,nearest)+12)));
  },
  // Zoom a crowded group only as far as every centre in the original view allows.
  fit(width,height,scale,players,focus,hideDetails) {
    if (players.length<=6) return scale;
    let fit=Math.min(width-52,height-148)/104;
    const pad=hideDetails ? 15 : 27;
    for (const p of players) {
      const dx=Math.abs(p.x-focus.x), dy=p.y-focus.y;
      const edge=height/2-(dy<0 ? this.top : this.bottom);
      if (dx*scale>width/2+this.epsilon || Math.abs(dy)*scale>edge+this.epsilon) continue;
      fit=Math.min(fit,(width/2-13)/Math.max(1,dx),(edge-pad)/Math.max(1,Math.abs(dy)));
    }
    return Math.max(scale,fit);
  }
};
