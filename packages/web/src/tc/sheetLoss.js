// 시트대로 맞추면 정말 없어지는 칸 수. 같은 행의 다른 바뀐 칸으로 옮겨 간 값은 잃는 것이 아니다(REQ-0084).
export function lostCells(preview) {
  const rows = new Map(preview.rows.map((r) => [r.id, r.fields]));
  let lost = 0;
  for (const { id, changes } of preview.change) {
    const after = rows.get(id) ?? {};
    for (const x of changes) {
      if (x.before !== "" && (after[x.field] ?? "") === "" && !changes.some((y) => y !== x && after[y.field] === x.before)) lost++;
    }
  }
  return lost;
}
