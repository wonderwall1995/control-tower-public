export type OutputKind = 'source' | 'spec' | 'bundle';
export type OutputFormat = 'png' | 'svg' | 'xml' | 'json';
export function outputExtension(kind: OutputKind, format: OutputFormat = 'json'): string {
    return kind === 'bundle' || (kind === 'spec' && (format === 'png' || format === 'svg')) ? '.zip' : '.' + format;
}

export function filenameStem(filename: string): string {
    return filename.trim().replace(/(?:\.rusty\.json|\.json|\.md|\.zip|\.png|\.svg|\.xml)$/iu, '').trim();
}
export function defaultOutputName(title: string): string {
    const name = title.trim();
    return !name || name === '새 디자인' ? '디자인' : name;
}
export function prepareOutput(value: string, kind: OutputKind, format: OutputFormat = 'json'): { title: string; filename: string } {
    const title = filenameStem(value);
    if (!title || title.length > 180) throw new Error('파일 이름은 1~180자로 입력하세요.');
    if (/[<>:"/\\|?*]/u.test(title) || [...title].some(char => char.charCodeAt(0) < 32) || /[. ]$/u.test(title) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(title))
        throw new Error('파일 이름에 사용할 수 없는 문자나 이름이 포함되어 있습니다.');
    return { title, filename: title + outputExtension(kind, format) };
}
