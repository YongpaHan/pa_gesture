import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig(({ command, mode }) => {
  const shared = {
    server: {
      host: true,
      port: 5173,
    },
  };

  if (command !== "build" || mode === "demo") {
    return shared;
  }

  return {
    ...shared,
    publicDir: false,
    build: {
      lib: {
        entry: resolve(__dirname, "src/index.js"),
        name: "PaGesture",
        formats: ["es", "cjs"],
        fileName: (format) => (format === "es" ? "index.js" : "index.cjs"),
      },
      rollupOptions: {
        output: {
          exports: "named",
        },
      },
    },
  };
});
