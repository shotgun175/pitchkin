import type { AppConfig } from '../config/flavor';
import type { FailKind } from './lib/app/failed';

declare global {
  namespace App {
    /** What the error screen knows of what went wrong. */
    interface Error {
      why?: FailKind;
    }
    /** What an entry of the history stands for beside its address. */
    interface PageState {
      /** The step of the screen for signing in. */
      signin?: 'forgot' | 'code' | 'unfinished';
    }
  }
  /** Where this build runs. */
  const __PK_CONFIG__: AppConfig;
  /** Whether the build has the made-up test language. */
  const __PK_PSEUDO__: boolean;
  /** Whether the build has the diagnostics screen. */
  const __PK_DIAG__: boolean;
  /** The build's own name, which differs from one build to the next. */
  const __PK_BUILD_ID__: string;
  /** All of the above and what else differs from one build to the next, as JSON. */
  const __PK_FLAVOR__: string;

  interface Window {
    /** How often each directive of the content policy was violated; tt.js counts. */
    __pkCsp: Record<string, number>;
    /** False on a phone that is too old for the app; floor.js says so. */
    __pkFloor?: false;
    /** True once the app sees to its updates by itself; before that floor.js does. */
    __pkAlive?: true;
    /** Gives the link that is open back to the address; floor.js calls it before it loads the page again. */
    __pkBack?: () => void;
  }
}
