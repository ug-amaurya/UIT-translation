import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';

type JsonType = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

@Component({
  selector: 'app-json-tree',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './json-tree.component.html',
  styleUrl: './json-tree.component.css',
})
export class JsonTreeComponent {
  @Input() value: unknown = null;

  // Per-path expand/collapse overrides. Absent = use the depth-based default.
  private readonly overrides = new Map<string, boolean>();

  isExpanded(path: string, depth: number): boolean {
    return this.overrides.has(path) ? (this.overrides.get(path) as boolean) : depth < 2;
  }

  toggle(path: string, depth: number): void {
    this.overrides.set(path, !this.isExpanded(path, depth));
  }

  typeOf(value: unknown): JsonType {
    if (value === null || value === undefined) return 'null';
    if (Array.isArray(value)) return 'array';
    return typeof value as JsonType;
  }

  isContainer(value: unknown): boolean {
    const type = this.typeOf(value);
    return type === 'object' || type === 'array';
  }

  entriesOf(value: unknown): { key: string; value: unknown }[] {
    if (Array.isArray(value)) {
      return value.map((item, i) => ({ key: String(i), value: item }));
    }
    if (value && typeof value === 'object') {
      return Object.entries(value as Record<string, unknown>).map(([key, val]) => ({
        key,
        value: val,
      }));
    }
    return [];
  }

  previewOf(value: unknown): string {
    const type = this.typeOf(value);
    const count = this.entriesOf(value).length;
    return type === 'array' ? `Array(${count})` : `Object(${count})`;
  }

  formatLeaf(value: unknown): string {
    const type = this.typeOf(value);
    if (type === 'string') return `"${value}"`;
    if (type === 'null') return 'null';
    return String(value);
  }
}
