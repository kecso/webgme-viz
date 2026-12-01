/** A node of the webgme-json-importer JSON format (as exported by `exportProjectJson`). */
export interface JsonNode {
  id?: string;
  path?: string;
  guid?: string;
  alias?: string;
  attributes?: Record<string, unknown>;
  attribute_meta?: Record<string, Record<string, unknown>>;
  pointers?: Record<string, string | null>;
  pointer_meta?: Record<string, Record<string, unknown>>;
  mixins?: string[];
  registry?: Record<string, unknown>;
  sets?: Record<string, string[]>;
  member_attributes?: Record<string, Record<string, Record<string, unknown>>>;
  member_registry?: Record<string, Record<string, Record<string, unknown>>>;
  children?: JsonNode[];
  children_meta?: Record<string, unknown>;
}

export interface StorageOptions {
  url: string;
  gmeConfig: Record<string, unknown>;
  /** npm package providing `JSONImporter` (default `webgme-json-importer`, or `$LIVE_JSON_IMPORTER`). */
  importerPackage?: string;
}

export function matchesNode(current: JsonNode, fixture: JsonNode): boolean;
export function mergeState(current: JsonNode, fixture: JsonNode): JsonNode;
export function conceptPasses(state: JsonNode): JsonNode[];
export function rootRefsPasses(state: JsonNode): JsonNode[];
export function finalPass(state: JsonNode): JsonNode;
export function findInState(state: JsonNode, predicate: (node: JsonNode) => boolean): JsonNode | undefined;
export function findByName(state: JsonNode, name: string): JsonNode | undefined;
export function childNames(state: JsonNode): Array<unknown>;

export function applyStates(
  options: StorageOptions & {
    projectId: string;
    branchName?: string;
    states: JsonNode[];
    messages?: string[];
  },
): Promise<string[]>;

export function createProjectFromStates(
  options: StorageOptions & {
    name: string;
    owner?: string;
    seed?: string;
    kind?: string;
    description?: string;
    states?: JsonNode[];
    messages?: string[];
    tags?: Record<string, number>;
    branches?: Array<{ name: string; fromIndex?: number; states?: JsonNode[]; messages?: string[] }>;
  },
): Promise<{ projectId: string; commits: string[] }>;

export function loadFixtures(options: {
  url: string;
  gmeConfig: Record<string, unknown>;
  manifestPath: string;
  log?: (message: string) => void;
}): Promise<string[]>;

export function exportProjectJson(
  options: StorageOptions & { projectId: string; branchName?: string; commitHash?: string },
): Promise<JsonNode>;

export function connectStorage(options: StorageOptions): Promise<{ close(): Promise<void> } & Record<string, unknown>>;
