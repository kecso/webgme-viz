import type { Point } from '@webgme-viz/diagram-core';
import type { ShapeResolver } from '@webgme-viz/svg-shapes';
import type { GmeClientLike, VisualizationFlavor, WebGMEVisualizer } from '@webgme-viz/visualizer';

export type LegacyWebGmeDragInfo = Record<string, unknown>;

export interface ClassicStateChangeEvent {
  activeObject?: string | null;
  activeAspect?: string | null;
  activeSelection?: string[];
}

export interface ClassicGmeStateLike {
  getActiveObject?(): string | null;
  getActiveAspect?(): string | null;
  registerActiveObject?(nodeId: string, opts?: { suppressVisualizerFromNode?: boolean }): void;
  registerActiveSelection?(nodeIds: string[]): void;
  on?(eventName: string, listener: (model: unknown, value: unknown) => void): void;
  off?(eventName: string, listener: (model: unknown, value: unknown) => void): void;
}

export interface ClassicToolbarItemHandle {
  hide?(): void;
  show?(): void;
  enabled?(flag: boolean): void;
  destroy?(): void;
}

export interface ClassicToolbarLike {
  addSeparator?(): ClassicToolbarItemHandle | void;
  addButton(opts: {
    title: string;
    icon?: string;
    text?: string;
    clickFn: () => void;
  }): ClassicToolbarItemHandle | void;
  addTextBox?(opts: {
    label?: string;
    placeholder?: string;
    textChangedFn: (oldVal: string, newVal: string) => void;
  }): ClassicToolbarItemHandle | void;
  /** Dropdown selector (used for flavor actions with `toolbarOptions`, e.g. the MetaEditor sheet picker) */
  addDropDownButton?(opts: {
    title: string;
    text?: string;
    items: ReadonlyArray<{ value: string; label: string }>;
    selectedValue?: string;
    selectFn: (value: string) => void;
  }): ClassicToolbarItemHandle | void;
}

export interface ClassicKeyboardListener {
  onKeyDown(eventArgs: { combo: string }): boolean;
  onKeyUp?(eventArgs: { combo: string }): boolean;
}

export interface ClassicKeyboardManagerLike {
  setListener(listener: ClassicKeyboardListener): void;
  unsetListener(listener: ClassicKeyboardListener): void;
}

export interface ClassicDropEventLike {
  clientX?: number;
  clientY?: number;
  pageX?: number;
  pageY?: number;
}

export interface ClassicDropTargetLike {
  makeDroppable(
    el: unknown,
    callbacks: {
      over?: (event: ClassicDropEventLike, dragInfo: LegacyWebGmeDragInfo) => boolean | void;
      out?: (event: ClassicDropEventLike) => void;
      drop?: (event: ClassicDropEventLike, dragInfo: LegacyWebGmeDragInfo) => void;
    },
  ): void;
  destroyDroppable?(el: unknown): void;
}

export interface ClassicCanvasHostLike {
  attachVisualizer(visualizer: WebGMEVisualizer): void;
  setShapeResolver?(resolver: ShapeResolver): void;
  exportSvg?(): string;
  getBoundingClientRect?(): { left: number; top: number; width: number; height: number };
  style?: { width?: string; height?: string };
  remove?(): void;
}

export interface ClassicPanelContainerLike {
  appendChild?(child: unknown): void;
  getBoundingClientRect?(): { left: number; top: number; width: number; height: number };
}

export interface ClassicWebGmePanelOptions {
  client: GmeClientLike;
  container: ClassicPanelContainerLike;
  flavor?: VisualizationFlavor;
  state?: ClassicGmeStateLike;
  toolbar?: ClassicToolbarLike;
  keyboardManager?: ClassicKeyboardManagerLike;
  dropTarget?: ClassicDropTargetLike;
  /** Optional canvas factory (defaults to creating `<gme-diagram-canvas>` in browsers) */
  createCanvas?: () => ClassicCanvasHostLike;
  onExportSvg?: (svgMarkup: string) => void;
  onTitleChange?: (title: string) => void;
}

export interface ClassicVisualizerDescriptor {
  id: string;
  title: string;
  panel: string;
  DEBUG_ONLY: boolean;
}

export interface ClipboardCapableScope {
  copySelection?(nodeIds: string[], edgeIds: string[], ctx: { activeObjectId: string | null; activeTabId: string | null }): unknown;
  pasteSelection?(
    ctx: { activeObjectId: string | null; activeTabId: string | null },
    client: GmeClientLike,
    offset?: Point,
  ): string[];
}
