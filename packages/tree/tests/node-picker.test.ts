import { describe, expect, it } from 'vitest';
import {
  filterTree,
  flattenTree,
  isPickerNodeSelectable,
  resolveNodePickerRoots,
  resolvePickerInitialExpanded,
  togglePickerSelection,
  type TreeNode,
} from '../src/index.js';

const SAMPLE_FOREST: TreeNode[] = [
  {
    id: '/pkg-air',
    label: 'DroneAirframe',
    subtitle: 'package',
    parentId: '',
    childCount: 2,
    selectable: false,
    children: [
      {
        id: '/pkg-air/struct',
        label: 'StructuralElement',
        subtitle: 'part def',
        icon: '□',
        parentId: '/pkg-air',
        childCount: 0,
        selectable: true,
        children: [],
      },
      {
        id: '/pkg-air/frame',
        label: 'CarbonFrame',
        subtitle: 'part def',
        icon: '□',
        parentId: '/pkg-air',
        childCount: 0,
        selectable: true,
        children: [],
      },
    ],
  },
  {
    id: '/pkg-prop',
    label: 'DronePropulsion',
    subtitle: 'package',
    parentId: '',
    childCount: 1,
    selectable: false,
    children: [
      {
        id: '/pkg-prop/rotor',
        label: 'Rotor',
        subtitle: 'part def',
        icon: '□',
        parentId: '/pkg-prop',
        childCount: 0,
        selectable: true,
        children: [],
      },
    ],
  },
];

describe('Contextual Treeview Picker helpers (@webgme-viz/tree)', () => {
  it('resolves roots, initial expanded ancestors for pre-selected targets, and search preservation', () => {
    const roots = resolveNodePickerRoots({
      title: 'Link Supertype',
      nodes: SAMPLE_FOREST,
      initialSelectedIds: ['/pkg-prop/rotor'],
    });
    expect(roots).toHaveLength(2);

    const expanded = resolvePickerInitialExpanded(roots, {
      initialSelectedIds: ['/pkg-prop/rotor'],
    });
    expect(expanded.has('/pkg-prop')).toBe(true);

    const filtered = filterTree(roots, 'Structural');
    expect(filtered).toHaveLength(1);
    expect(filtered[0]?.id).toBe('/pkg-air');
    expect(filtered[0]?.children.map((c) => c.id)).toEqual(['/pkg-air/struct']);

    const rows = flattenTree(filtered, expanded, true);
    expect(rows.map((r) => `${r.depth}:${r.node.id}`)).toEqual([
      '0:/pkg-air',
      '1:/pkg-air/struct',
    ]);
  });

  it('handles multi-select and single-select toggles and selectability overrides', () => {
    let sel = new Set<string>(['/pkg-air/struct']);
    sel = togglePickerSelection(sel, '/pkg-prop/rotor', true);
    expect(Array.from(sel).sort()).toEqual(['/pkg-air/struct', '/pkg-prop/rotor']);

    sel = togglePickerSelection(sel, '/pkg-air/struct', true);
    expect(Array.from(sel)).toEqual(['/pkg-prop/rotor']);

    const single = togglePickerSelection(sel, '/pkg-air/frame', false);
    expect(Array.from(single)).toEqual(['/pkg-air/frame']);

    const containerNode = SAMPLE_FOREST[0]!;
    const leafNode = SAMPLE_FOREST[0]!.children[0]!;
    expect(isPickerNodeSelectable(containerNode)).toBe(false);
    expect(isPickerNodeSelectable(leafNode)).toBe(true);
    expect(isPickerNodeSelectable(leafNode, (n) => n.id !== '/pkg-air/struct')).toBe(false);
  });
});
