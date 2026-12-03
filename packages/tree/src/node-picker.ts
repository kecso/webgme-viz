import type { GmeClientLike } from '@webgme-viz/visualizer';
import {
  collectAncestorIds,
  filterTree,
  flattenTree,
  type TreeFlavor,
  type TreeNode,
} from './core.js';

const BaseHTMLElement = (
  typeof HTMLElement !== 'undefined' ? HTMLElement : class {}
) as typeof HTMLElement;

/**
 * Configuration for opening `<gme-node-picker>` as a contextual modal treeview picker.
 */
export interface NodePickerOptions<TMeta = Record<string, unknown>> {
  readonly title: string;
  readonly subtitle?: string;
  readonly confirmLabel?: string;
  readonly cancelLabel?: string;
  readonly searchPlaceholder?: string;
  readonly emptyMessage?: string;
  readonly multiSelect?: boolean;
  readonly initialSelectedIds?: readonly string[];
  readonly nodes?: readonly TreeNode<TMeta>[];
  readonly client?: GmeClientLike;
  readonly flavor?: TreeFlavor<Record<string, unknown>, TMeta>;
  readonly config?: Record<string, unknown>;
  readonly isSelectable?: (node: TreeNode<TMeta>) => boolean;
  readonly defaultExpandedIds?: readonly string[];
}

/**
 * Minimal imperative surface accepted by `openNodePicker`.
 */
export interface NodePickerElementLike<TMeta = Record<string, unknown>> {
  open(options: NodePickerOptions<TMeta>): Promise<readonly string[] | null>;
}

/**
 * Resolves the source forest for `<gme-node-picker>` from direct `nodes` or a `TreeFlavor`.
 */
export function resolveNodePickerRoots<TMeta = Record<string, unknown>>(
  options: NodePickerOptions<TMeta>,
): TreeNode<TMeta>[] {
  if (Array.isArray(options.nodes)) {
    return [...options.nodes];
  }
  if (options.flavor && options.client) {
    return options.flavor.buildTree({
      client: options.client,
      config: options.config ?? {},
    });
  }
  return [];
}

/**
 * Computes initial expanded node IDs so defaults and pre-selected ancestors are visible.
 */
export function resolvePickerInitialExpanded<TMeta = Record<string, unknown>>(
  roots: readonly TreeNode<TMeta>[],
  options: Pick<NodePickerOptions<TMeta>, 'defaultExpandedIds' | 'initialSelectedIds'>,
): Set<string> {
  const expanded = new Set<string>(options.defaultExpandedIds ?? []);
  if (roots.length <= 6) {
    for (const root of roots) {
      if (root.children.length > 0) expanded.add(root.id);
    }
  }
  for (const selectedId of options.initialSelectedIds ?? []) {
    for (const ancId of collectAncestorIds(roots, selectedId)) {
      expanded.add(ancId);
    }
  }
  return expanded;
}

/**
 * Applies a single- or multi-select toggle to a picker selection set.
 */
export function togglePickerSelection(
  current: ReadonlySet<string>,
  nodeId: string,
  multiSelect: boolean,
): Set<string> {
  if (!multiSelect) {
    return new Set([nodeId]);
  }
  const next = new Set(current);
  if (next.has(nodeId)) {
    next.delete(nodeId);
  } else {
    next.add(nodeId);
  }
  return next;
}

/**
 * Checks whether a picker tree node is selectable given node metadata and optional override.
 */
export function isPickerNodeSelectable<TMeta = Record<string, unknown>>(
  node: TreeNode<TMeta>,
  isSelectable?: (node: TreeNode<TMeta>) => boolean,
): boolean {
  if (isSelectable) return Boolean(node.selectable && isSelectable(node));
  return Boolean(node.selectable);
}

/**
 * Reusable modal treeview picker Web Component (`<gme-node-picker>`) for
 * contextual single- or multi-target link selection across views.
 */
export class GmeNodePickerElement extends BaseHTMLElement implements NodePickerElementLike {
  private readonly shadow: ShadowRoot;
  private readonly backdropEl: HTMLDivElement;
  private readonly titleEl: HTMLDivElement;
  private readonly subtitleEl: HTMLDivElement;
  private readonly searchInputEl: HTMLInputElement;
  private readonly listEl: HTMLDivElement;
  private readonly countEl: HTMLSpanElement;
  private readonly cancelBtn: HTMLButtonElement;
  private readonly confirmBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private options: NodePickerOptions = { title: 'Select Element' };
  private roots: TreeNode[] = [];
  private query = '';
  private expandedIds = new Set<string>();
  private selectedIds = new Set<string>();
  private isOpen = false;
  private resolver: ((ids: readonly string[] | null) => void) | null = null;
  private keydownHandler: ((ev: KeyboardEvent) => void) | null = null;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: 'open' });
    this.shadow.innerHTML = `
      <style>
        :host {
          position: fixed;
          inset: 0;
          z-index: 65;
          pointer-events: none;
          font-family: var(--gme-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif);
          font-size: 12px;
          color: #0f172a;
        }
        .np-backdrop {
          display: none;
          width: 100%;
          height: 100%;
          align-items: center;
          justify-content: center;
          background: rgba(15, 23, 42, 0.45);
          padding: 16px;
          box-sizing: border-box;
          pointer-events: auto;
        }
        .np-backdrop.open { display: flex; }
        .np-modal {
          width: min(500px, 100%);
          max-height: 78vh;
          display: flex;
          flex-direction: column;
          background: #ffffff;
          border: 1px solid #cbd5e1;
          border-radius: 10px;
          box-shadow: 0 22px 48px rgba(15, 23, 42, 0.28);
          overflow: hidden;
        }
        .np-header {
          padding: 10px 14px;
          background: #f1f5f9;
          border-bottom: 1px solid #e2e8f0;
          display: flex;
          align-items: flex-start;
          justify-content: space-between;
          gap: 10px;
        }
        .np-title {
          font-size: 13px;
          font-weight: 700;
          color: #0f172a;
        }
        .np-subtitle {
          font-size: 11px;
          color: #64748b;
          margin-top: 2px;
        }
        .np-close {
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #475569;
          border-radius: 5px;
          width: 24px;
          height: 24px;
          cursor: pointer;
          font-size: 14px;
          line-height: 1;
          flex-shrink: 0;
        }
        .np-search {
          padding: 8px 12px;
          border-bottom: 1px solid #e2e8f0;
          background: #f8fafc;
        }
        .np-search input {
          width: 100%;
          box-sizing: border-box;
          font-size: 12px;
          padding: 6px 9px;
          border: 1px solid #cbd5e1;
          border-radius: 5px;
          background: #ffffff;
          color: #0f172a;
        }
        .np-list {
          flex: 1;
          min-height: 200px;
          max-height: 420px;
          overflow-y: auto;
          padding: 6px;
        }
        .np-row {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 5px 8px;
          border-radius: 5px;
          cursor: pointer;
          user-select: none;
        }
        .np-row:hover { background: #f1f5f9; }
        .np-row.selected { background: #dbeafe; }
        .np-row.container-only { color: #475569; font-weight: 600; }
        .np-toggle {
          width: 16px;
          height: 16px;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          border: 0;
          background: transparent;
          color: #64748b;
          cursor: pointer;
          padding: 0;
          font-size: 11px;
          flex-shrink: 0;
        }
        .np-toggle.leaf { visibility: hidden; pointer-events: none; }
        .np-check {
          margin: 0;
          flex-shrink: 0;
          cursor: pointer;
        }
        .np-icon {
          font-size: 12px;
          color: #64748b;
          flex-shrink: 0;
        }
        .np-label {
          flex: 1;
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .np-sub {
          font-size: 11px;
          color: #64748b;
          margin-left: 4px;
        }
        .np-badge {
          font-size: 10px;
          padding: 1px 6px;
          border-radius: 999px;
          background: #e2e8f0;
          color: #334155;
          flex-shrink: 0;
        }
        .np-empty {
          padding: 24px 12px;
          text-align: center;
          color: #94a3b8;
        }
        .np-footer {
          padding: 10px 14px;
          border-top: 1px solid #e2e8f0;
          background: #f8fafc;
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
        }
        .np-count { font-size: 11px; color: #475569; }
        .np-actions { display: flex; gap: 8px; }
        .np-actions button {
          font-size: 12px;
          padding: 5px 12px;
          border-radius: 5px;
          border: 1px solid #cbd5e1;
          background: #ffffff;
          color: #0f172a;
          cursor: pointer;
        }
        .np-actions button.primary {
          background: #2563eb;
          border-color: #2563eb;
          color: #ffffff;
          font-weight: 600;
        }
      </style>
      <div class="np-backdrop">
        <div class="np-modal" role="dialog" aria-modal="true">
          <div class="np-header">
            <div>
              <div class="np-title"></div>
              <div class="np-subtitle"></div>
            </div>
            <button type="button" class="np-close" title="Close">✕</button>
          </div>
          <div class="np-search">
            <input type="search" />
          </div>
          <div class="np-list"></div>
          <div class="np-footer">
            <span class="np-count"></span>
            <div class="np-actions">
              <button type="button" class="np-cancel">Cancel</button>
              <button type="button" class="np-confirm primary">Apply</button>
            </div>
          </div>
        </div>
      </div>
    `;

    this.backdropEl = this.shadow.querySelector('.np-backdrop')!;
    this.titleEl = this.shadow.querySelector('.np-title')!;
    this.subtitleEl = this.shadow.querySelector('.np-subtitle')!;
    this.searchInputEl = this.shadow.querySelector('.np-search input')!;
    this.listEl = this.shadow.querySelector('.np-list')!;
    this.countEl = this.shadow.querySelector('.np-count')!;
    this.cancelBtn = this.shadow.querySelector('.np-cancel')!;
    this.confirmBtn = this.shadow.querySelector('.np-confirm')!;
    this.closeBtn = this.shadow.querySelector('.np-close')!;

    this.closeBtn.addEventListener('click', () => this.close(null));
    this.cancelBtn.addEventListener('click', () => this.close(null));
    this.confirmBtn.addEventListener('click', () => {
      this.close(Array.from(this.selectedIds));
    });
    this.backdropEl.addEventListener('click', (ev: MouseEvent) => {
      if (ev.target === this.backdropEl) this.close(null);
    });
    this.searchInputEl.addEventListener('input', () => {
      this.query = this.searchInputEl.value;
      this.renderRows();
    });
  }

  open<TMeta = Record<string, unknown>>(
    options: NodePickerOptions<TMeta>,
  ): Promise<readonly string[] | null> {
    if (this.isOpen) {
      this.close(null);
    }
    this.options = options as NodePickerOptions;
    this.roots = resolveNodePickerRoots(this.options);
    this.query = '';
    this.searchInputEl.value = '';
    this.selectedIds = new Set(this.options.initialSelectedIds ?? []);
    this.expandedIds = resolvePickerInitialExpanded(this.roots, this.options);
    this.isOpen = true;

    this.titleEl.textContent = this.options.title;
    this.subtitleEl.textContent = this.options.subtitle ?? '';
    this.subtitleEl.style.display = this.options.subtitle ? 'block' : 'none';
    this.searchInputEl.placeholder = this.options.searchPlaceholder ?? 'Filter elements by name or type...';
    this.cancelBtn.textContent = this.options.cancelLabel ?? 'Cancel';
    this.confirmBtn.textContent = this.options.confirmLabel ?? 'Apply';
    this.backdropEl.classList.add('open');

    if (this.keydownHandler) window.removeEventListener('keydown', this.keydownHandler);
    this.keydownHandler = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isOpen) {
        ev.preventDefault();
        this.close(null);
      }
    };
    window.addEventListener('keydown', this.keydownHandler);

    this.renderRows();
    queueMicrotask(() => this.searchInputEl.focus());

    return new Promise((resolve) => {
      this.resolver = resolve;
    });
  }

  close(result: readonly string[] | null = null): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdropEl.classList.remove('open');
    if (this.keydownHandler) {
      window.removeEventListener('keydown', this.keydownHandler);
      this.keydownHandler = null;
    }
    const res = this.resolver;
    this.resolver = null;
    res?.(result);
  }

  private renderRows(): void {
    const multi = Boolean(this.options.multiSelect);
    const filtered = this.query.trim() ? filterTree(this.roots, this.query) : this.roots;
    const rows = flattenTree(filtered, this.expandedIds, Boolean(this.query.trim()));
    this.listEl.replaceChildren();

    if (rows.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'np-empty';
      empty.textContent = this.options.emptyMessage ?? 'No matching elements found.';
      this.listEl.appendChild(empty);
    } else {
      for (const row of rows) {
        const { node, depth, expanded, hasChildren } = row;
        const canSelect = isPickerNodeSelectable(node, this.options.isSelectable);
        const isSelected = this.selectedIds.has(node.id);

        const rowEl = document.createElement('div');
        rowEl.className = 'np-row';
        rowEl.dataset['nodeId'] = node.id;
        rowEl.style.paddingLeft = `${8 + depth * 16}px`;
        if (isSelected) rowEl.classList.add('selected');
        if (!canSelect) rowEl.classList.add('container-only');
        rowEl.title = `${node.label}${node.subtitle ? ` (${node.subtitle})` : ''}`;

        const toggleBtn = document.createElement('button');
        toggleBtn.type = 'button';
        toggleBtn.className = `np-toggle${hasChildren ? '' : ' leaf'}`;
        toggleBtn.textContent = expanded ? '▾' : '▸';
        toggleBtn.addEventListener('click', (ev) => {
          ev.stopPropagation();
          if (this.expandedIds.has(node.id)) this.expandedIds.delete(node.id);
          else this.expandedIds.add(node.id);
          this.renderRows();
        });
        rowEl.appendChild(toggleBtn);

        if (canSelect && multi) {
          const cb = document.createElement('input');
          cb.type = 'checkbox';
          cb.className = 'np-check';
          cb.checked = isSelected;
          cb.addEventListener('click', (ev) => ev.stopPropagation());
          cb.addEventListener('change', () => {
            this.selectedIds = togglePickerSelection(this.selectedIds, node.id, true);
            this.renderRows();
          });
          rowEl.appendChild(cb);
        }

        if (node.icon) {
          const iconEl = document.createElement('span');
          iconEl.className = 'np-icon';
          iconEl.textContent = node.icon;
          rowEl.appendChild(iconEl);
        }

        const labelEl = document.createElement('span');
        labelEl.className = 'np-label';
        labelEl.textContent = node.label;
        if (node.subtitle) {
          const subEl = document.createElement('span');
          subEl.className = 'np-sub';
          subEl.textContent = node.subtitle;
          labelEl.appendChild(subEl);
        }
        rowEl.appendChild(labelEl);

        for (const badge of node.badges ?? []) {
          const b = document.createElement('span');
          b.className = 'np-badge';
          b.textContent = badge.text;
          rowEl.appendChild(b);
        }

        rowEl.addEventListener('click', () => {
          if (!canSelect) {
            if (hasChildren) {
              if (this.expandedIds.has(node.id)) this.expandedIds.delete(node.id);
              else this.expandedIds.add(node.id);
              this.renderRows();
            }
            return;
          }
          this.selectedIds = togglePickerSelection(this.selectedIds, node.id, multi);
          this.renderRows();
        });

        rowEl.addEventListener('dblclick', () => {
          if (!multi && canSelect) {
            this.selectedIds = new Set([node.id]);
            this.close([node.id]);
          }
        });

        this.listEl.appendChild(rowEl);
      }
    }

    const n = this.selectedIds.size;
    this.countEl.textContent = `${n} selected`;
    this.confirmBtn.disabled = !multi && n === 0 && (this.options.initialSelectedIds?.length ?? 0) === 0;
  }
}

export function defineNodePickerElement(tagName = 'gme-node-picker'): void {
  if (typeof customElements === 'undefined') return;
  if (!customElements.get(tagName)) {
    customElements.define(tagName, GmeNodePickerElement);
  }
}

/**
 * Convenience helper to open a Contextual Treeview Picker on any `NodePickerElementLike`.
 */
export function openNodePicker<TMeta = Record<string, unknown>>(
  pickerEl: NodePickerElementLike<TMeta>,
  options: NodePickerOptions<TMeta>,
): Promise<readonly string[] | null> {
  return pickerEl.open(options);
}
