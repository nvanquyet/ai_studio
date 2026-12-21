/** Studio floor renderer (canvas 2D, no libs): 2d blueprint, 25d isometric office, 3d orbit camera. Fed with the console snapshot. */
declare module '@office' {
  export interface Office { setSnapshot(s: unknown): void; setMode(m: '2d' | '25d' | '3d'): void; select(id: string | null): void; readonly mode: string }
  export function createGraph(canvas: HTMLCanvasElement, handlers: { onFrame?: (o: unknown) => void; onSelect?: (id: string | null) => void }): Office;
}
