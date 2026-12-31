export interface Point {
    x: number;
    y: number;
}
export interface Size {
    width: number;
    height: number;
}
export interface View extends Point {
    zoom: number;
}
export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 2;
export const ZOOM_OPTIONS = Array.from({ length: 39 }, (_, index) => (index + 2) / 20);
export const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));
/** 프레임을 페이지 작업공간 안에 둔다. 위쪽은 프레임 이름표 자리 40px를 남긴다. */
export function boundFrame(position: Point, frame: Size, world: Size): Point { return { x: Math.round(clamp(position.x, 0, world.width - frame.width) * 100) / 100, y: Math.round(clamp(position.y, Math.min(40, world.height - frame.height), world.height - frame.height) * 100) / 100 }; }
/** 사각형(프레임 등)을 화면 왼쪽 위 근처에 보이게 하는 카메라. */
export function viewFor(target: Point, zoom: number, viewport: Size, world: Size): View { return boundView({ zoom, x: 48 - target.x * zoom, y: Math.max(48, 52 * zoom) - target.y * zoom }, viewport, world); }
export function boundView(view: View, viewport: Size, world: Size): View {
    // A 0-size viewport is a hidden tab (CT keeps RD mounted under display:none, REQ-0021): keep the view as it was.
    if (viewport.width <= 0 || viewport.height <= 0)
        return view;
    const axis = (value: number, visible: number, total: number): number => clamp(value, Math.min(48, visible - total * view.zoom - 48), Math.max(48, visible - total * view.zoom - 48));
    return { zoom: view.zoom, x: axis(view.x, viewport.width, world.width), y: axis(view.y, viewport.height, world.height) };
}
export function zoomAt(view: View, target: number, anchor: Point, viewport: Size, world: Size): View {
    const zoom = clamp(Math.round(target * 100) / 100, ZOOM_MIN, ZOOM_MAX);
    const ratio = zoom / view.zoom;
    return boundView({ zoom, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio }, viewport, world);
}
