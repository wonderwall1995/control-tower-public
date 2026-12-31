import { readFile, stat } from 'node:fs/promises';
import { PNG } from 'pngjs';
import type { RgbaImage } from './pixel.ts';

/** Node 전용 PNG 입출력. 비교 엔진 본체(index)는 브라우저에서도 쓰도록 여기에 두지 않는다. */

const MAX_PNG_BYTES = 64 * 1024 * 1024;

/** PNG 버퍼를 8비트 RGBA로 푼다. 팔레트·16비트·인터레이스도 RGBA로 바뀐다. */
export function decodePng(buffer: Uint8Array): RgbaImage {
    const png = PNG.sync.read(Buffer.from(buffer.buffer, buffer.byteOffset, buffer.byteLength));
    return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.byteLength) };
}

export async function readPng(path: string): Promise<RgbaImage> {
    const info = await stat(path);
    if (info.size > MAX_PNG_BYTES)
        throw new Error('PNG가 너무 큽니다: ' + path);
    return decodePng(await readFile(path));
}

export function encodePng(image: RgbaImage): Buffer {
    const png = new PNG({ width: image.width, height: image.height });
    png.data = Buffer.from(image.data.buffer, image.data.byteOffset, image.data.byteLength);
    return PNG.sync.write(png);
}

