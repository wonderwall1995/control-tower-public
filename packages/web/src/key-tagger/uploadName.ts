// 올린 파일의 사이드바 이름. 그 이름이 비었거나 같은 파일(경로)이면 그대로, 다른 파일이 쓰고 있으면 `이름 (2).csv`부터 빈 번호.
// 경로가 빈 항목은 끌어 놓기 중에 이 파일 자리로 넣어 둔 '올리는 중' 표시라 같은 파일로 본다.
export function uploadName(file: { name: string; path: string }, find: (name: string) => { path: string } | undefined): string {
  const free = (n: string) => { const e = find(n); return !e || e.path === '' || e.path === file.path }
  if (free(file.name)) return file.name
  const dot = file.name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [file.name.slice(0, dot), file.name.slice(dot)] : [file.name, '']
  for (let i = 2; i < 10_000; i++) if (free(`${stem} (${i})${ext}`)) return `${stem} (${i})${ext}`
  throw new Error('같은 이름의 파일이 너무 많아요.')
}
