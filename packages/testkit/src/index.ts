// The test kit (spec 12.11): test-only, never imported by app or Worker code.
export { seededRng, TEST_EPOCH, testClock, type TestClock } from './rng';
export { checkProperty, projectRuntime } from './property';
