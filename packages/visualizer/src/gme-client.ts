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
  getRegistry(name: string): unknown;
  getPointerId?(name: string): string | null;
  getSetNames?(): string[];
  getMemberIds?(setName: string): string[];
  getMemberRegistry?(setName: string, memberId: string, regName: string): unknown;
  isLibraryRoot?(): boolean;
  isLibraryElement?(): boolean;
}

/**
 * Minimal structural interface matching `webgme-engine` Client API.
 */
export interface GmeClientLike {
  addUI(context: unknown, callback: (events: TerritoryEvent[]) => void): string;
  removeUI(territoryId: string): void;
  updateTerritory(territoryId: string, patterns: TerritoryPatterns): void;
  getNode(nodeId: string): GmeNodeLike | null;
  getAspectTerritoryPattern?(nodeId: string, aspectName: string): TerritoryRule;
  isProjectReadOnly?(): boolean;
  isCommitReadOnly?(): boolean;
  startTransaction?(msg?: string): void;
  completeTransaction?(msg?: string, callback?: (err: unknown) => void): void;
}
