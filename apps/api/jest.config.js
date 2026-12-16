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
  },
  testEnvironment: 'node',
};
