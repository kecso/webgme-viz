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

export type TerritorySetsRule = number | Record<string, number>;

export interface TerritoryRule {
  children: number;
  sets?: TerritorySetsRule;
  [extraKey: string]: unknown;
}

export type TerritoryPatterns = Record<string, TerritoryRule>;

/**
 * Minimal structural interface matching `webgme-engine` GMENode.
 * Keeps `@webgme-viz/visualizer` zero-dependency and easily mockable in tests.
 */
export interface GmeNodeLike {
  getId(): string;
  getGuid?(): string;
  getLibraryGuid?(): string | null;
  getMetaTypeId?(): string | null;
  getParentId(): string | null;
  getBaseId?(): string | null;
  getChildrenIds(): string[];
  getAttribute(name: string): unknown;
  getOwnAttribute?(name: string): unknown;
  getAttributeNames?(): string[];
  getOwnAttributeNames?(): string[];
  getRegistry(name: string): unknown;
  getRegistryNames?(): string[];
  getOwnRegistry?(name: string): unknown;
  getOwnRegistryNames?(): string[];
  getPointerId?(name: string): string | null;
  getOwnPointerId?(name: string): string | null;
  getPointerNames?(): string[];
  getOwnPointerNames?(): string[];
  getValidPointerNames?(): string[];
  getSetNames?(): string[];
  getMemberIds?(setName: string): string[];
  getMemberRegistry?(setName: string, memberId: string, regName: string): unknown;
  getValidAspectNames?(): string[];
  /**
   * Direct containment rule targets only: it does NOT include the types derived from them
   * (on a real client, `Component` but not `Gain` / `Source`). Prefer the detailed variant.
   */
  getValidChildrenTypes?(): string[];
  /**
   * Every meta type that may be created in this node, derived types included; the value is
   * `false` when its multiplicity limit is already reached. `aspect` narrows it to an aspect.
   */
  getValidChildrenTypesDetailed?(aspect?: string | null, noFilter?: boolean): Record<string, boolean>;
  getValidPointerTarget?(pointerName: string): string[];
  /** Direct subtype/instance paths of this node in the inheritance hierarchy (`webgme-engine`). */
  getInstancePaths?(): string[];
  getValidAttributeNames?(): string[];
  getOwnValidAttributeNames?(): string[];
  getAttributeMeta?(name: string): Record<string, unknown> | undefined;
  getOwnValidAspectNames?(): string[];
  getConstraintNames?(): string[];
  getOwnConstraintNames?(): string[];
  getConstraint?(name: string): Record<string, unknown> | undefined;
  getMixinPaths?(): string[];
  getOwnMixinPaths?(): string[];
  getJsonMeta?(): GmeJsonMeta;
  getOwnJsonMeta?(): GmeJsonMeta;
  isConnection?(): boolean;
  isAbstract?(): boolean;
  isMetaNode?(): boolean;
  isTypeOf?(metaId: string): boolean;
  isInstanceOf?(baseId: string): boolean;
  /** Returns true when this node is a valid target of `sourcePath`'s pointer `pointerName`. */
  isValidTargetOf?(sourcePath: string, pointerName: string): boolean;
  isLibraryRoot?(): boolean;
  isLibraryElement?(): boolean;
  /** Library namespace (`''` for project nodes, `'lib'` / `'lib.nested'` for library nodes) */
  getNamespace?(): string;
  /** `namespace.name` for library nodes, plain name otherwise */
  getFullyQualifiedName?(): string;
  /** Root node id of the (fully qualified) library `name` (call on the project ROOT) */
  getLibraryRootId?(name: string): string | null;
}

import type { GmeMetaRule } from './meta-rules.js';

export interface GmeJsonMeta {
  /** Containment rule. NOTE: read targets with `getMetaRuleItems` (real format = parallel arrays). */
  children?: GmeMetaRule;
  /** Pointer / set rules by name (same shape as `children`). */
  pointers?: Record<string, GmeMetaRule>;
  attributes?: Record<
    string,
    {
      type?: string;
      default?: unknown;
      desc?: string;
      readonly?: boolean;
      hidden?: boolean;
      min?: number;
      max?: number;
      regexp?: string;
      multiline?: boolean;
      multilineType?: string;
      isPassword?: boolean;
      enum?: Array<string | number>;
    }
  >;
  aspects?: Record<string, string[]>;
  constraints?: Record<string, Record<string, unknown>>;
  mixins?: string[];
}

export interface CreateNodeParams {
  parentId: string;
  baseId: string;
  position?: { x: number; y: number };
}

/**
 * Parameters of `client.copyMoreNodes` / `client.moveMoreNodes`: the container
 * under `parentId`, plus one entry per source node path (value = per-node overrides
 * such as `{ registry: { position } }`).
 */
export type MoreNodesParams = { parentId: string } & Record<string, unknown>;

export type GmeNetworkStatus =
  | 'CONNECTED'
  | 'DISCONNECTED'
  | 'RECONNECTED'
  | 'INCOMPATIBLE_CONNECTION'
  | 'CONNECTION_ERROR'
  | 'JWT_ABOUT_TO_EXPIRE'
  | 'JWT_EXPIRED'
  | 'UNCAUGHT_EXCEPTION'
  | (string & {});

export type GmeBranchStatus =
  | 'SYNC'
  | 'AHEAD_SYNC'
  | 'AHEAD_NOT_SYNC'
  | 'PULLING'
  | 'MERGING'
  | 'ERROR'
  | (string & {});

export type GmeNotificationSeverity = 'info' | 'success' | 'warning' | 'error';

export interface GmeNotification {
  readonly id: string;
  readonly message: string;
  readonly severity: GmeNotificationSeverity;
  readonly timestamp: number;
  readonly read?: boolean;
  readonly source?: string;
  readonly details?: Record<string, unknown>;
}

/** Event names emitted by `webgme-engine` browser `Client` (`src/client/constants.js`). */
export const WEBGME_CLIENT_EVENTS = {
  NETWORK_STATUS_CHANGED: 'NETWORK_STATUS_CHANGED',
  BRANCH_STATUS_CHANGED: 'BRANCH_STATUS_CHANGED',
  PROJECT_OPENED: 'PROJECT_OPENED',
  PROJECT_CLOSED: 'PROJECT_CLOSED',
  BRANCH_OPENED: 'BRANCH_OPENED',
  BRANCH_CLOSED: 'BRANCH_CLOSED',
  BRANCH_CHANGED: 'BRANCH_CHANGED',
  NEW_COMMIT_STATE: 'NEW_COMMIT_STATE',
  UNDO_AVAILABLE: 'UNDO_AVAILABLE',
  REDO_AVAILABLE: 'REDO_AVAILABLE',
  NOTIFICATION: 'NOTIFICATION',
  PLUGIN_NOTIFICATION: 'PLUGIN_NOTIFICATION',
  PLUGIN_INITIATED: 'PLUGIN_INITIATED',
  PLUGIN_FINISHED: 'PLUGIN_FINISHED',
  CONNECTED_USERS_CHANGED: 'CONNECTED_USERS_CHANGED',
} as const;

/**
 * Minimal structural interface matching `webgme-engine` Client API.
 */
export interface GmeClientLike {
  addUI(context: unknown, callback: (events: TerritoryEvent[]) => void): string;
  removeUI(territoryId: string): void;
  updateTerritory(territoryId: string, patterns: TerritoryPatterns): void;
  getNode(nodeId: string): GmeNodeLike | null;
  getAllMetaNodes?(): GmeNodeLike[];
  /** Fully qualified names of all (including nested) libraries of the open project */
  getLibraryNames?(): string[];
  getAspectTerritoryPattern?(nodeId: string, aspectName: string): TerritoryRule;
  isProjectReadOnly?(): boolean;
  isCommitReadOnly?(): boolean;
  startTransaction?(msg?: string): void;
  completeTransaction?(msg?: string, callback?: (err: unknown) => void): void;

  // Live webgme-engine session / status / undo-redo / notification API (all optional)
  addEventListener?(event: string, handler: (client: unknown, data: unknown) => void): void;
  removeEventListener?(event: string, handler: (client: unknown, data: unknown) => void): void;
  getActiveProjectId?(): string | null;
  getActiveBranchName?(): string | null;
  getActiveCommitHash?(): string | null;
  getNetworkStatus?(): GmeNetworkStatus | null;
  getBranchStatus?(): GmeBranchStatus | null;
  getUserId?(): string | null | undefined;
  canUndo?(branchName?: string): boolean;
  canRedo?(branchName?: string): boolean;
  undo?(branchName: string, callback?: (err: unknown) => void): void;
  redo?(branchName: string, callback?: (err: unknown) => void): void;
  forkCurrentBranch?(
    newName: string | null | undefined,
    commitHash: string | null | undefined,
    callback?: (err: unknown, forkName?: string) => void,
  ): void;
  notifyUser?(
    notification: string | { message: string; severity?: string; [k: string]: unknown },
  ): void;

  // Live webgme-engine PluginManager API (all optional)
  filterPlugins?(pluginIds: readonly string[], nodePath?: string): string[];
  getCurrentPluginContext?(
    pluginId?: string,
    activeNodeId?: string,
    activeSelectionIds?: readonly string[],
  ): Record<string, unknown>;
  runBrowserPlugin?(
    pluginId: string,
    context: Record<string, unknown>,
    callback: (err: unknown, result?: unknown) => void,
  ): void;
  runServerPlugin?(
    pluginId: string,
    context: Record<string, unknown>,
    callback: (err: unknown, result?: unknown) => void,
  ): void;
  abortPlugin?(executionId: string): void;
  getRunningPlugins?(): Record<string, unknown>;

  // Standard WebGME mutation methods (optional for read-only mocks)
  setAttribute?(nodeId: string, name: string, value: unknown, msg?: string): void;
  delAttribute?(nodeId: string, name: string, msg?: string): void;
  setRegistry?(nodeId: string, name: string, value: unknown, msg?: string): void;
  delRegistry?(nodeId: string, name: string, msg?: string): void;
  setPointer?(nodeId: string, name: string, targetId: string, msg?: string): void;
  delPointer?(nodeId: string, name: string, msg?: string): void;
  /**
   * NOTE: unlike `GmeNodeLike.getMemberRegistry(setName, memberId, regName)`, the
   * real webgme client takes the member BEFORE the set name here:
   * `client.setMemberRegistry(path, memberPath, setId, regName, value, msg)`.
   */
  setMemberRegistry?(
    nodeId: string,
    memberId: string,
    setName: string,
    regName: string,
    value: unknown,
    msg?: string,
  ): void;
  addMember?(nodeId: string, memberId: string, setName: string, msg?: string): void;
  removeMember?(nodeId: string, memberId: string, setName: string, msg?: string): void;
  delMember?(nodeId: string, memberId: string, setName: string, msg?: string): void;
  createSet?(nodeId: string, setName: string, msg?: string): void;
  deleteSet?(nodeId: string, setName: string, msg?: string): void;
  createNode?(params: CreateNodeParams, msg?: string): string | null;
  deleteNode?(nodeId: string, msg?: string): void;
  deleteNodes?(nodeIds: string[], msg?: string): void;
  /** `params.parentId` is the target container; every other key is a source node path. */
  copyMoreNodes?(params: MoreNodesParams, msg?: string): Record<string, string> | void;
  moveMoreNodes?(params: MoreNodesParams, msg?: string): Record<string, string> | void;
  getValidConnectionTypes?(srcId: string, dstId: string, containerId?: string): string[];

  // Meta-rule mutation methods (used by MetaEditorFlavor)
  setChildMeta?(nodeId: string, childId: string, min?: number, max?: number, msg?: string): void;
  delChildMeta?(nodeId: string, childId: string, msg?: string): void;
  setPointerMetaTarget?(
    nodeId: string,
    name: string,
    targetId: string,
    min?: number,
    max?: number,
    msg?: string,
  ): void;
  /**
   * Creates / extends a pointer or set rule including its RULE-LEVEL limits (`max: 1` makes it a
   * pointer). Prefer it over `setPointerMetaTarget` when the rule may not exist yet.
   */
  setPointerMeta?(
    nodeId: string,
    name: string,
    rule: { min?: number; max?: number; items?: Array<{ id: string; min?: number; max?: number }> },
    msg?: string,
  ): void;
  delPointerMetaTarget?(nodeId: string, name: string, targetId: string, msg?: string): void;
  delPointerMeta?(nodeId: string, name: string, msg?: string): void;
  setAttributeMeta?(nodeId: string, name: string, schema: Record<string, unknown>, msg?: string): void;
  delAttributeMeta?(nodeId: string, name: string, msg?: string): void;
  setAspectMetaTarget?(nodeId: string, aspectName: string, targetId: string, msg?: string): void;
  delAspectMetaTarget?(nodeId: string, aspectName: string, targetId: string, msg?: string): void;
  delAspectMeta?(nodeId: string, aspectName: string, msg?: string): void;
  setConstraint?(nodeId: string, name: string, constraint: Record<string, unknown>, msg?: string): void;
  delConstraint?(nodeId: string, name: string, msg?: string): void;
  setBase?(nodeId: string, baseId: string, msg?: string): void;
  delBase?(nodeId: string, msg?: string): void;
  addMixin?(nodeId: string, mixinId: string, msg?: string): void;
  delMixin?(nodeId: string, mixinId: string, msg?: string): void;
}
