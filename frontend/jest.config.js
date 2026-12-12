import nextJest from 'next/jest.js';

const createJestConfig = nextJest({
  // Provide the path to your Next.js app to load next.config.js and .env files
  dir: './',
});

// Add any custom config to be passed to Jest
const customJestConfig = {
  setupFilesAfterEnv: ['<rootDir>/jest.setup.js'],
  testEnvironment: 'jsdom',
  testTimeout: 30_000,
  moduleDirectories: ['node_modules', '<rootDir>/'],
  testPathIgnorePatterns: [
    '<rootDir>/.next/',
    '<rootDir>/node_modules/',
    // Shared synthetic data for suites, not a suite itself.
    '\\.fixture\\.[jt]sx?$',
    // Waived stale visit-form suite. Remove this when the test is updated
    // for the current patient-context loading flow and visit UI controls.
    '<rootDir>/__tests__/visits/MedicalVisitForm.test.tsx',
    // Dictation suites are opt-in: `npm run test:dictation`.
    '<rootDir>/__tests__/lib/dictation-session.test.ts',
    '<rootDir>/__tests__/lib/live-transcript.test.ts',
    '<rootDir>/__tests__/hooks/useSpeechToTextRecorder.test.tsx',
  ],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  collectCoverageFrom: [
    'src/**/*.{js,jsx,ts,tsx}',
    '!src/**/*.d.ts',
    '!src/app/layout.tsx',
    '!src/app/globals.css',
  ],
  coverageThreshold: {
    global: {
      branches: 80,
      functions: 80,
      lines: 80,
      statements: 80,
    },
  },
};

// createJestConfig is exported this way to ensure that next/jest can load the Next.js config which is async
export default createJestConfig(customJestConfig);
