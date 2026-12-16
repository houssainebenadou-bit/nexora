/** @type {import('jest').Config} */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    // Transpile only (isolatedModules in tsconfig). Unit tests mock
    // PrismaService, so they run without a generated Prisma client or a
    // database; full type checking happens in `npm run build` after
    // `prisma generate`.
    '^.+\\.ts$': 'ts-jest',
    // pdfkit >= 0.17 pulls ESM-only dependencies (fontkit, linebreak,
    // png-js and their ESM sub-dependencies). Jest's CommonJS runtime
    // cannot load them directly, so transpile just those packages to
    // CommonJS for tests. Production Node >= 20.19/22 requires them
    // natively; this transform is test-only.
    '^.+\\.m?js$': [
      'babel-jest',
      {
        presets: [['@babel/preset-env', { targets: { node: 'current' } }]],
        configFile: false,
        babelrc: false,
      },
    ],
  },
  transformIgnorePatterns: [
    '/node_modules/(?!(fontkit|linebreak|png-js|brotli|dfa|unicode-properties|unicode-trie)/)',
  ],
  moduleNameMapper: {
    // unicode-properties selects its trie loader via the package
    // "imports" field (#binary-trie -> binaryTrie.node.js, which uses
    // import.meta.url and cannot be transpiled to CommonJS). The
    // browser variant (base64-embedded trie) is equivalent and
    // transforms cleanly; test-only mapping.
    '^#binary-trie$':
      '<rootDir>/../node_modules/unicode-properties/binaryTrie.browser.js',
  },
  testEnvironment: 'node',
};
