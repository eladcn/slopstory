import { defineConfig } from 'vitest/config';

// One knob for the whole suite: the timing-bound legs (mob-lerp in prediction.test.ts, the
// second-tab hit wait in combat.test.ts, the dead-body spread in the smoke file) measure real
// wall-clock windows, and on this 2-vCPU box a co-scheduled Chromium starves their frame cadence
// past margins that are correct on a quiet machine. Files run one at a time instead.
// ponytail: serial files cost wall clock; upgrade to bounded parallelism per project if the box grows.
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
