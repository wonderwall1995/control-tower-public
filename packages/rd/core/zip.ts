export interface ZipEntry {
    name: string;
    data: Uint8Array;
}
export function createZip(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
    if (entries.length > 100 || new Set(entries.map(item => item.name)).size !== entries.length)
        throw new Error('ZIP 항목 개수 또는 이름 오류');
    const encoder = new TextEncoder();
    const parts: Uint8Array[] = [];
    const central: Uint8Array[] = [];
    let offset = 0;
    const crc32 = (data: Uint8Array): number => { let crc = 0xffffffff; for (const byte of data) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++)
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    } return (crc ^ 0xffffffff) >>> 0; };
    for (const entry of entries) {
        if (!/^[a-zA-Z0-9_.-]+$/u.test(entry.name) || entry.name === '..')
            throw new Error('ZIP 파일명 오류');
        const name = encoder.encode(entry.name);
        const checksum = crc32(entry.data);
        const local = new Uint8Array(30 + name.length);
        const header = new DataView(local.buffer);
        header.setUint32(0, 0x04034b50, true);
        header.setUint16(4, 20, true);
        header.setUint16(6, 0x800, true);
        header.setUint16(12, 33, true);
        header.setUint32(14, checksum, true);
        header.setUint32(18, entry.data.length, true);
        header.setUint32(22, entry.data.length, true);
        header.setUint16(26, name.length, true);
        local.set(name, 30);
        const directory = new Uint8Array(46 + name.length);
        const meta = new DataView(directory.buffer);
        meta.setUint32(0, 0x02014b50, true);
        meta.setUint16(4, 20, true);
        meta.setUint16(6, 20, true);
        meta.setUint16(8, 0x800, true);
        meta.setUint16(14, 33, true);
        meta.setUint32(16, checksum, true);
        meta.setUint32(20, entry.data.length, true);
        meta.setUint32(24, entry.data.length, true);
        meta.setUint16(28, name.length, true);
        meta.setUint32(42, offset, true);
        directory.set(name, 46);
        parts.push(local, entry.data);
        central.push(directory);
        offset += local.length + entry.data.length;
        if (offset > 128000000)
            throw new Error('ZIP은 128MB 이하여야 합니다.');
    }
    const centralSize = central.reduce((size, item) => size + item.length, 0);
    const end = new Uint8Array(22);
    const footer = new DataView(end.buffer);
    footer.setUint32(0, 0x06054b50, true);
    footer.setUint16(8, entries.length, true);
    footer.setUint16(10, entries.length, true);
    footer.setUint32(12, centralSize, true);
    footer.setUint32(16, offset, true);
    const output = new Uint8Array(offset + centralSize + end.length);
    let position = 0;
    for (const part of [...parts, ...central, end]) {
        output.set(part, position);
        position += part.length;
    }
    return output;
}
