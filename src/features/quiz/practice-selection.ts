export function hasUnsavedSelection(current: string[], saved: string[]): boolean {
  const left = [...new Set(current)].sort();
  const right = [...new Set(saved)].sort();
  return left.length !== right.length || left.some((value, index) => value !== right[index]);
}
