import { Component, Input } from '@angular/core';
import { CommonModule } from '@angular/common';
import { DiffNode } from './json-diff.util';

@Component({
  selector: 'app-json-diff-view',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './json-diff-view.component.html',
  styleUrl: './json-diff-view.component.css',
})
export class JsonDiffViewComponent {
  @Input() diff: DiffNode | null = null;

  private readonly overrides = new Map<string, boolean>();

  isExpanded(path: string, depth: number): boolean {
    return this.overrides.has(path) ? (this.overrides.get(path) as boolean) : depth < 2;
  }

  toggle(path: string, depth: number): void {
    this.overrides.set(path, !this.isExpanded(path, depth));
  }

  formatValue(value: unknown): string {
    if (value === undefined) return '—';
    if (value === null) return 'null';
    if (typeof value === 'string') return `"${value}"`;
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  }
}
