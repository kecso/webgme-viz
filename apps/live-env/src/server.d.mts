import type { ChildProcess } from 'node:child_process';

export const DEFAULT_DATA_DIR: string;
export const DEFAULT_MANIFEST: string;

export function getFreePort(): Promise<number>;

export interface LiveServer {
  url: string;
  port: number;
  dataDir: string;
  /** The effective webgme gmeConfig (needed by node-side storage helpers). */
  gmeConfig: Record<string, unknown>;
  /** Project ids created from the fixture manifest. */
  projects: string[];
  stop(): Promise<void>;
}

export interface StartLiveServerOptions {
  port?: number;
  dataDir?: string;
  /** Load the JSON fixtures after start (default `true`). */
  fixtures?: boolean;
  manifestPath?: string;
  log?: (message: string) => void;
}

export function startLiveServer(options?: StartLiveServerOptions): Promise<LiveServer>;
export type { ChildProcess };
