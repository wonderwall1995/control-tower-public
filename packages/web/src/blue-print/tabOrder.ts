/** Puts `from` where `to` is: after it when moving right, before it when moving left. */
export function moveTab(tabs: string[], from: string, to: string) {
  const at = tabs.indexOf(to);
  if (at < 0 || !tabs.includes(from)) return tabs;
  const next = tabs.filter((tab) => tab !== from);
  next.splice(at, 0, from);
  return next;
}
