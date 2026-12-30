import type {Observation} from './behavior';
import type {Regression} from './regressions';
import type {ButtonDesignRecord} from './button-evidence';
export type Track = 'explore' | 'browser' | 'review';
export interface RunOptions {
  mode?: 'tests' | 'release' | 'light';
  source?: string;
  component?: string;
  files?: string[];
  independent?: true;
}
export interface RunResult { status: 'pass' | 'fail' | 'error'; log: string; failureId?: string; observations?: Observation[]; }
export interface StateContext {
  state: Record<string, unknown>;
  report(record: Record<string, unknown>): void;
}
interface Context extends StateContext {
  repo: string;
  plan(prompt: string): Promise<string>;
  run(sha: string, options: RunOptions): Promise<RunResult>;
}
export interface ExploreContext extends Context { sha: string; }
export interface ReviewContext extends Context { publish: boolean; mentionedPr?: number; regressions?: Regression[]; buttonDesign?: ButtonDesignRecord; }
