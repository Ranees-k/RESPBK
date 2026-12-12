import { defineConfig, type Plugin } from "vitest/config";

function stripLegacyDecorators(): Plugin {
  return {
    name: "strip-legacy-decorators",
    enforce: "pre",
    transform(code, id) {
      if (!id.includes("/src/server/") || !code.includes("@")) return null;
      const next = code.replace(/^[ \t]*@[A-Za-z0-9_]+(\((?:[^()]|\([^()]*\))*\))?[ \t]*$/gm, "");
      return next === code ? null : { code: next, map: null };
    },
  };
}

export default defineConfig({
  plugins: [stripLegacyDecorators()],
  test: {
    environment: "node",
    fileParallelism: false,
    include: ["src/server/**/*.test.ts"],
    env: {
      MERIDIAN_DB: "memory",
    },
  },
});
