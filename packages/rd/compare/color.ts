/** 계산 스타일의 rgb()/rgba() 색을 읽고 ΔE(CIE76)를 구한다. */
export type Rgba = [number, number, number, number];

const COLOR_FUNCTION = /rgba?\(([^)]*)\)/g;

export function parseColors(value: string): Rgba[] {
    const colors: Rgba[] = [];
    for (const match of value.matchAll(COLOR_FUNCTION)) {
        const parts = (match[1] ?? '').split(/[\s,/]+/).filter(Boolean);
        if (parts.length < 3 || parts.length > 4)
            continue;
        const alphaText = parts[3];
        const alpha = alphaText === undefined ? 1 : alphaText.endsWith('%') ? Number(alphaText.slice(0, -1)) / 100 : Number(alphaText);
        const color: Rgba = [Number(parts[0]), Number(parts[1]), Number(parts[2]), alpha];
        if (color.every(Number.isFinite))
            colors.push(color);
    }
    if (value.trim() === 'transparent')
        colors.push([0, 0, 0, 0]);
    return colors;
}

function toLab([r, g, b, a]: Rgba): [number, number, number] {
    // 흰 바탕에 합성해 투명도 차이도 색 차이로 본다.
    const channel = (value: number) => {
        const c = (value * a + 255 * (1 - a)) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    const [lr, lg, lb] = [channel(r), channel(g), channel(b)];
    const x = (lr * 0.4124 + lg * 0.3576 + lb * 0.1805) / 0.95047;
    const y = lr * 0.2126 + lg * 0.7152 + lb * 0.0722;
    const z = (lr * 0.0193 + lg * 0.1192 + lb * 0.9505) / 1.08883;
    const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
    return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

export function deltaE(a: Rgba, b: Rgba): number {
    const [l1, a1, b1] = toLab(a);
    const [l2, a2, b2] = toLab(b);
    return Math.hypot(l1 - l2, a1 - a2, b1 - b2);
}

/** 두 색 문자열의 최대 ΔE. 색으로 읽을 수 없으면 null. */
export function colorDistance(before: string, after: string): number | null {
    const left = parseColors(before);
    const right = parseColors(after);
    if (left.length === 0 || left.length !== right.length)
        return null;
    return Math.max(...left.map((color, index) => deltaE(color, right[index]!)));
}
