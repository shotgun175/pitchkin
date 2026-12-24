import type { AppConfig } from '../config/flavor';

declare global {
  /** Where this build runs. */
  const __PK_CONFIG__: AppConfig;
  /** Whether the build has the made-up test language. */
  const __PK_PSEUDO__: boolean;
  /** Whether the build has the diagnostics screen. */
  const __PK_DIAG__: boolean;
  /** The build's own name, which differs from one build to the next. */
  const __PK_BUILD_ID__: string;
}
