export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function setStatus(message: string, tone: 'info' | 'error' = 'info'): void {
  const node = document.getElementById('status');
  if (!node) return;
  node.textContent = message;
  node.dataset.tone = tone;
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
