/**
 * Follow a drag across a chart, to pick a stretch of time, wherever the
 * pointer goes until the button comes up: past the chart's edges too, where
 * the chart holds it to its ends. Listened for on the window, not by holding
 * the pointer to the chart, so the chart's own pieces (its readout of the time
 * under the pointer) still follow it as before.
 *
 * Before this the drag was the chart's alone, and leaving the chart dropped
 * it: dragged out past the right, where the plot meets the chart's edge, the
 * pick was lost; out past the left the pointer was still over the axis or the
 * lane names, so it held (the user, 18 December).
 *
 * `onEnd` hears where the button came up, or null when the drag was called
 * off (the browser took the pointer, or the button was let go where the page
 * could not hear it). Returns how to stop following early.
 */
export function followDrag(onMove: (clientX: number) => void, onEnd: (clientX: number | null) => void): () => void {
  const move = (e: PointerEvent) => {
    // The button came up out of the page's hearing (another window): call it off.
    if ((e.buttons & 1) === 0) { stop(); onEnd(null); return; }
    onMove(e.clientX);
  };
  const up = (e: PointerEvent) => { stop(); onEnd(e.clientX); };
  const cancel = () => { stop(); onEnd(null); };
  function stop() {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
  }
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  return stop;
}
