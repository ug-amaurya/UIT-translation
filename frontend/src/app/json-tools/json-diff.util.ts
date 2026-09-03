export type DiffStatus = 'added' | 'removed' | 'changed' | 'unchanged';

export interface DiffNode {
  key: string;
  path: string;
  status: DiffStatus;
  oldValue?: unknown;
  newValue?: unknown;
  children?: DiffNode[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

function containerStatus(children: DiffNode[]): DiffStatus {
  return children.some((child) => child.status !== 'unchanged') ? 'changed' : 'unchanged';
}

/**
 * Computes a structural diff between two JSON-compatible values.
 * Objects are compared key-by-key (union of both sides' keys); arrays are
 * compared index-by-index — a positional diff, not a reordering-aware
 * longest-common-subsequence diff, which is fine for form-shaped JSON where
 * array order is stable between an input and its translated output.
 */
export function computeJsonDiff(a: unknown, b: unknown, key = 'root', path = ''): DiffNode {
  const currentPath = path || key;

  if (isPlainObject(a) && isPlainObject(b)) {
    const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)]));
    const children = keys.map((k) =>
      computeJsonDiff(a[k], b[k], k, currentPath ? `${currentPath}.${k}` : k),
    );
    return { key, path: currentPath, status: containerStatus(children), children };
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    const length = Math.max(a.length, b.length);
    const children: DiffNode[] = [];
    for (let i = 0; i < length; i++) {
      children.push(computeJsonDiff(a[i], b[i], String(i), `${currentPath}[${i}]`));
    }
    return { key, path: currentPath, status: containerStatus(children), children };
  }

  const aExists = a !== undefined;
  const bExists = b !== undefined;
  if (!aExists && bExists) return { key, path: currentPath, status: 'added', newValue: b };
  if (aExists && !bExists) return { key, path: currentPath, status: 'removed', oldValue: a };
  if (valuesEqual(a, b)) {
    return { key, path: currentPath, status: 'unchanged', oldValue: a, newValue: b };
  }
  return { key, path: currentPath, status: 'changed', oldValue: a, newValue: b };
}

/** Counts leaf-level added/removed/changed nodes in a diff tree, for a summary badge. */
export function summarizeDiff(node: DiffNode): { added: number; removed: number; changed: number } {
  const summary = { added: 0, removed: 0, changed: 0 };
  const walk = (n: DiffNode): void => {
    if (n.children) {
      n.children.forEach(walk);
      return;
    }
    if (n.status === 'added') summary.added++;
    else if (n.status === 'removed') summary.removed++;
    else if (n.status === 'changed') summary.changed++;
  };
  walk(node);
  return summary;
}
