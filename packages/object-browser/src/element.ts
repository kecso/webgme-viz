import {
  GmeTreeElement,
  OBJECT_BROWSER_FLAVOR_ID,
  type BuiltinTreeFlavorId,
  type ObjectBrowserFlavorConfig,
  type ObjectBrowserNodeMeta,
  type TreeMode,
  type TreeNode,
} from '@webgme-viz/tree';
import type { ObjectTreeNode } from './core.js';

function mapTreeNodeToObjectNode(node: TreeNode<ObjectBrowserNodeMeta>): ObjectTreeNode {
  return {
    id: node.id,
    name: node.label,
    parentId: node.parentId,
    metaTypeName: node.meta?.metaTypeName,
    childCount: node.childCount,
    isConnection: Boolean(node.meta?.isConnection),
    isAbstract: Boolean(node.meta?.isAbstract),
    isLibraryRoot: Boolean(node.meta?.isLibraryRoot),
    isLibraryElement: Boolean(node.meta?.isLibraryElement),
    children: node.children.map(mapTreeNodeToObjectNode),
  };
}

/**
 * Configurable Object Browser / Project Map (`<gme-object-browser>`).
 *
 * Built directly on `@webgme-viz/tree`'s generic `<gme-tree>` component using the
 * `'object-browser'` containment flavor. Supports both `mode="panel"` (inplace
 * layout widget) and `mode="popup"` (opened via a central toolbar button).
 */
export class GmeObjectBrowserElement extends GmeTreeElement<
  ObjectBrowserFlavorConfig,
  ObjectBrowserNodeMeta
> {
  protected override getDefaultMode(): TreeMode {
    return 'popup';
  }

  protected override getDefaultFlavor(): BuiltinTreeFlavorId {
    return OBJECT_BROWSER_FLAVOR_ID;
  }

  protected override getFocusComponentName(): string {
    return 'object-browser';
  }

  protected override emitSelectEvent(node: TreeNode<ObjectBrowserNodeMeta>): void {
    super.emitSelectEvent(node);
    this.dispatchEvent(
      new CustomEvent('gme-object-select', {
        detail: { nodeId: node.id, node: mapTreeNodeToObjectNode(node) },
        bubbles: true,
        composed: true,
      }),
    );
  }

  protected override emitOpenEvent(node: TreeNode<ObjectBrowserNodeMeta>): void {
    super.emitOpenEvent(node);
    this.dispatchEvent(
      new CustomEvent('gme-object-open', {
        detail: { nodeId: node.id, node: mapTreeNodeToObjectNode(node) },
        bubbles: true,
        composed: true,
      }),
    );
  }
}

export function defineObjectBrowserElement(tagName = 'gme-object-browser'): void {
  if (typeof customElements !== 'undefined' && !customElements.get(tagName)) {
    customElements.define(tagName, GmeObjectBrowserElement);
  }
}

defineObjectBrowserElement();
