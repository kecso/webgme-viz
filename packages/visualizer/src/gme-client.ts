export const TERRITORY_EVENT_LOAD = 'load';
export const TERRITORY_EVENT_UPDATE = 'update';
export const TERRITORY_EVENT_UNLOAD = 'unload';
export const TERRITORY_EVENT_COMPLETE = 'complete';
export const TERRITORY_EVENT_INCOMPLETE = 'incomplete';

export type TerritoryEventType =
  | typeof TERRITORY_EVENT_LOAD
  | typeof TERRITORY_EVENT_UPDATE
  | typeof TERRITORY_EVENT_UNLOAD
  | typeof TERRITORY_EVENT_COMPLETE
  | typeof TERRITORY_EVENT_INCOMPLETE;

export interface TerritoryEvent {
  eid: string | null;
  etype: TerritoryEventType;
}

export interface TerritoryRule {
  children: number;
  [extraKey: string]: unknown;
}

export type TerritoryPatterns = Record<string, TerritoryRule>;

/**
 * Minimal structural interface matching `webgme-engine` GMENode.
 * Keeps `@webgme-viz/visualizer` zero-dependency and easily mockable in tests.
 */
export interface GmeNodeLike {
  getId(): string;
  getParentId(): string | null;
  getBaseId?(): string | null;
  getChildrenIds(): string[];
  getAttribute(name: string): unknown;
  getAttributeNames?(): string[];
  getRegistry(name: string): unknown;
  getRegistryNames?(): string[];
  getOwnRegistry?(name: string): unknown;
  getPointerId?(name: string): string | null;
  getPointerNames?(): string[];
  getSetNames?(): string[];
  getMemberIds?(setName: string): string[];
  getMemberRegistry?(setName: string, memberId: string, regName: string): unknown;
  getValidAspectNames?(): string[];
  getValidChildrenTypes?(): string[];
  getValidPointerTarget?(pointerName: string): string[];
  isConnection?(): boolean;
  isAbstract?(): boolean;
  isMetaNode?(): boolean;
  isTypeOf?(metaId: string): boolean;
  isLibraryRoot?(): boolean;
  isLibraryElement?(): boolean;
}

export interface CreateNodeParams {
  parentId: string;
  baseId: string;
  position?: { x: number; y: number };
}

/**
 * Minimal structural interface matching `webgme-engine` Client API.
 */
export interface GmeClientLike {
  addUI(context: unknown, callback: (events: TerritoryEvent[]) => void): string;
  removeUI(territoryId: string): void;
  updateTerritory(territoryId: string, patterns: TerritoryPatterns): void;
  getNode(nodeId: string): GmeNodeLike | null;
  getAllMetaNodes?(): GmeNodeLike[];
  getAspectTerritoryPattern?(nodeId: string, aspectName: string): TerritoryRule;
  isProjectReadOnly?(): boolean;
  isCommitReadOnly?(): boolean;
  startTransaction?(msg?: string): void;
  completeTransaction?(msg?: string, callback?: (err: unknown) => void): void;

  // Standard WebGME mutation methods (optional for read-only mocks)
  setAttribute?(nodeId: string, name: string, value: unknown, msg?: string): void;
  delAttribute?(nodeId: string, name: string, msg?: string): void;
  setRegistry?(nodeId: string, name: string, value: unknown, msg?: string): void;
  delRegistry?(nodeId: string, name: string, msg?: string): void;
  setPointer?(nodeId: string, name: string, targetId: string, msg?: string): void;
  delPointer?(nodeId: string, name: string, msg?: string): void;
  setMemberRegistry?(
    nodeId: string,
    setName: string,
    memberId: string,
    regName: string,
    value: unknown,
    msg?: string,
  ): void;
  addMember?(nodeId: string, memberId: string, setName: string, msg?: string): void;
  removeMember?(nodeId: string, memberId: string, setName: string, msg?: string): void;
  createNode?(params: CreateNodeParams, msg?: string): string | null;
  deleteNode?(nodeId: string, msg?: string): void;
  deleteNodes?(nodeIds: string[], msg?: string): void;
  copyMoreNodes?(
    params: Record<string, unknown>,
    parentId: string,
    msg?: string,
  ): Record<string, string> | void;
  moveMoreNodes?(
    params: Record<string, unknown>,
    parentId: string,
    msg?: string,
  ): Record<string, string> | void;
  getValidConnectionTypes?(srcId: string, dstId: string, containerId?: string): string[];
}
