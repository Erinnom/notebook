import { defineConfig } from "vitest/config";

/**
 * Tests BACKEND — conteneurs réels requis :
 *   - PostgreSQL : DATABASE_URL (nb-pg, postgres:18-alpine)
 *   - Redis      : REDIS_URL (nb-redis, redis:8-alpine)
 * Les fichiers partagent la même base : exécution séquentielle.
 */
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    teardownTimeout: 15_000,
  },
});