import type { DesignFrame } from '@wonderwall1995/control-tower-rd/core';
import type { Point } from './drawing.ts';

/**
 * 프레임 이름표가 나타나는 영역(화면 px, 프레임 좌측 상단 모서리 기준).
 * 이름표는 프레임 위쪽 바깥(약 32px 높이 + 8px 틈)에 놓이므로 위로 넉넉히, 프레임 안으로는 조금만 잡는다.
 */
export const CAPTION_ZONE = { left: 16, right: 320, above: 56, below: 28 } as const;

/** 포인터(페이지 좌표)가 이름표 영역에 있는 프레임. 겹치면 나중에 그린(위에 있는) 프레임. */
export function captionZoneFrame(frames: readonly DesignFrame[], point: Point, zoom: number): string | null {
    for (let index = frames.length - 1; index >= 0; index--) {
        const frame = frames[index]!;
        const dx = (point.x - frame.x) * zoom, dy = (point.y - frame.y) * zoom;
        const right = Math.max(CAPTION_ZONE.left, Math.min(frame.width * zoom, CAPTION_ZONE.right));
        if (dx >= -CAPTION_ZONE.left && dx <= right && dy >= -CAPTION_ZONE.above && dy <= CAPTION_ZONE.below)
            return frame.id;
    }
    return null;
}
