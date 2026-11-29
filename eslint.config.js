import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import prettierConfig from 'eslint-config-prettier';

/**
 * ESLint flat config.
 *
 * Beyond the usual strictness, this config enforces the architectural
 * boundaries of the repository:
 *
 * 1. `src/client` and `src/shared` MUST NOT import runtime code from
 *    `src/server`. The client may import *types* from the server
 *    (e.g. to type an API response), which is why `allowTypeImports`
 *    is enabled for the client zone only.
 * 2. `src/shared` MUST NOT import from `src/client` either — shared code
 *    has to stay usable from both sides.
 * 3. `zod` may only be imported inside `src/shared/validation`. Everything
 *    else must go through the validation facade so the underlying schema
 *    library can be swapped (e.g. to yup) without touching consumers.
 * 4. Overlay internals are closed, and the declarative overlay components are
 *    opt-in: importing them fails until the caller disables the rule and says
 *    why (docs/overlay-design.md §5.1).
 * 5. Testbed cores draw every random number from `ctx.rng` so a seed replays
 *    them (docs/testbed/faults-and-seed.md §2): no `Math.random()` there.
 * 6. A dashboard layout (`src/client/testbed/cores/**`, the test layouts in
 *    `e2e/fixtures/`) imports the common dashboard through `widgets.ts` and
 *    `registry.ts` only (docs/testbed/dashboard.md §4).
 */
/** The client's boundaries (see the block that uses them). */
const CLIENT_BOUNDARIES = [
  {
    group: ['@server/*', '**/server/**'],
    allowTypeImports: true,
    message:
      'The client must not import server runtime code. Move shared code to src/shared. (Type-only imports are allowed.)',
  },
  {
    group: ['**/ui/overlay/internal/*'],
    message:
      'Overlay internals (the stack, the shell, the scroll lock) belong to the overlay module. Use useOverlay() — see docs/overlay-design.md.',
  },
  {
    group: ['**/ui/overlay/declarative'],
    message:
      'Overlays default to the imperative door: useOverlay(). The declarative components exist for three cases only - a body that needs a context from THIS subtree, a body that must keep re-rendering from live state, and always-visible (inline) layout. If one of those applies, disable this rule on the import line and write which one: // eslint-disable-next-line @typescript-eslint/no-restricted-imports -- <reason>',
  },
];

/** A testbed's layout and own screens, and the test layouts' client code. */
const LAYOUT_ZONE = ['src/client/testbed/cores/**/*.{ts,tsx}', 'e2e/fixtures/**/*.tsx'];

/** What the layout zone may not reach into: the common dashboard beyond widgets.ts / registry.ts. */
const LAYOUT_BOUNDARY = {
  group: [
    '**/testbed/dashboard/*',
    '**/testbed/views/*',
    '**/testbed/editing/*',
    '**/testbed/store/*',
    '**/client/api/*',
    '../dashboard/*',
    '../views/*',
    '../editing/*',
    '../store/*',
    '../../dashboard/*',
    '../../views/*',
    '../../editing/*',
    '../../store/*',
    '../../api/*',
    '../../../api/*',
  ],
  message:
    'A layout and its own screens use the common dashboard through src/client/testbed/widgets.ts (and registry.ts) only — docs/testbed/dashboard.md §4.',
};

export default tseslint.config(
  {
    ignores: ['node_modules/**', 'dist/**', 'coverage/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // `await` on non-promises is usually a bug, and floating promises hide failures.
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false }],
    },
  },
  // React hooks rules for the client.
  {
    files: ['src/client/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  // Boundaries for the client: no server runtime code, no overlay internals,
  // and the declarative overlay door is opt-in.
  //
  // All three live in ONE rule entry on purpose: flat config replaces a rule's
  // options wholesale, so a second block naming the same rule for overlapping
  // files would silently drop the boundaries above it. The layout zone below
  // repeats them (CLIENT_BOUNDARIES) for that reason.
  {
    files: ['src/client/**/*.{ts,tsx}'],
    ignores: ['src/client/ui/overlay/**', ...LAYOUT_ZONE],
    rules: {
      '@typescript-eslint/no-restricted-imports': ['error', { patterns: CLIENT_BOUNDARIES }],
    },
  },
  // A layout and a testbed's own screens (and the test layouts) use the
  // common dashboard only through src/client/testbed/widgets.ts and
  // registry.ts (docs/testbed/dashboard.md §4) — plus every client boundary.
  {
    files: LAYOUT_ZONE,
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        { patterns: [...CLIENT_BOUNDARIES, LAYOUT_BOUNDARY] },
      ],
    },
  },
  // The test layouts' client code follows the client's React rules.
  {
    files: ['e2e/fixtures/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: reactHooks.configs.recommended.rules,
  },
  // React Compiler skips a whole component that uses logical assignment
  // (`||=`, `??=`, `&&=`) — silently, leaving it unmemoized (CLAUDE.md).
  {
    files: ['src/client/**/*.tsx', 'e2e/fixtures/**/*.tsx'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'AssignmentExpression[operator=/^(\\|\\||&&|\\?\\?)=$/]',
          message:
            'React Compiler skips a component that uses logical assignment. Spell it out: `if (!x) x = y`.',
        },
      ],
      // …and so the spelled-out `if (x === null) x = y` must not be pushed back to `??=`.
      '@typescript-eslint/prefer-nullish-coalescing': ['error', { ignoreIfStatements: true }],
    },
  },
  // Boundary: shared may not import from client nor server at all.
  {
    files: ['src/shared/**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@server/*', '**/server/**', '@client/*', '**/client/**'],
              allowTypeImports: false,
              message: 'Shared code must not depend on server or client modules.',
            },
          ],
        },
      ],
    },
  },
  // Facade: zod is an implementation detail of src/shared/validation.
  {
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.ts'],
    ignores: ['src/shared/validation/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'zod',
              message:
                'Import from @shared/validation instead. zod is an implementation detail behind the validation facade.',
            },
            {
              name: 'zod/mini',
              message:
                'Import from @shared/validation instead. zod is an implementation detail behind the validation facade.',
            },
          ],
        },
      ],
    },
  },
  // Reproducibility: cores use the seeded ctx.rng, never Math.random.
  {
    files: [
      'src/server/testbed/cores/**/*.{ts,tsx}',
      // The common runtime's test cores are cores too.
      'src/server/testbed/testing/*-core/**/*.{ts,tsx}',
    ],
    rules: {
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message:
            'Use ctx.rng: every random behaviour of a core must replay from its seed (docs/testbed/faults-and-seed.md §2).',
        },
      ],
    },
  },
  // Read only (docs/spec.md §2): the agent core watches another program's
  // folder and must never change it. Every writing, deleting or process API is
  // refused here; the facade and Math.random rules are repeated because a
  // later block replaces the options of the same rule.
  {
    files: ['src/server/testbed/cores/agent/**/*.{ts,tsx}'],
    // Tests and scenes write synthetic agent folders of their own; the core does not.
    ignores: [
      'src/server/testbed/cores/agent/**/*.test.{ts,tsx}',
      'src/server/testbed/cores/agent/scenes/**',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'zod',
              message:
                'Import from @shared/validation instead. zod is an implementation detail behind the validation facade.',
            },
            {
              name: 'zod/mini',
              message:
                'Import from @shared/validation instead. zod is an implementation detail behind the validation facade.',
            },
            ...['fs', 'node:fs', 'child_process', 'node:child_process'].map((name) => ({
              name,
              message:
                'The agent core only reads the agent folder: use the read functions of node:fs/promises in source.ts (docs/spec.md §2).',
            })),
            ...['fs/promises', 'node:fs/promises'].map((name) => ({
              name,
              importNames: [
                'appendFile',
                'chmod',
                'chown',
                'copyFile',
                'cp',
                'lchown',
                'link',
                'lutimes',
                'mkdir',
                'mkdtemp',
                'rename',
                'rm',
                'rmdir',
                'symlink',
                'truncate',
                'unlink',
                'utimes',
                'writeFile',
              ],
              message:
                'The agent core never writes, moves or deletes in the agent folder (docs/spec.md §2).',
            })),
          ],
        },
      ],
      'no-restricted-properties': [
        'error',
        {
          object: 'Math',
          property: 'random',
          message:
            'Use ctx.rng: every random behaviour of a core must replay from its seed (docs/testbed/faults-and-seed.md §2).',
        },
        ...['write', 'spawn', 'spawnSync', '$'].map((property) => ({
          object: 'Bun',
          property,
          message: 'The agent core never writes files or runs programs (docs/spec.md §2).',
        })),
      ],
    },
  },
  // bun:test's `expect(...).rejects` matchers must be awaited at runtime but
  // are typed as non-thenable — keep the awaits, silence the false positive.
  {
    files: ['src/**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/await-thenable': 'off',
    },
  },
  // Config files at the repo root are not part of the typed project service.
  {
    files: ['eslint.config.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  prettierConfig,
);
