import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm", "cjs"],
  dts: true,
  // Source maps are not built: tsup embeds `sourcesContent`, so the map would
  // ship a second copy of the full TypeScript source to npm. The source is
  // already in the repository, so the map adds nothing, and omitting it keeps
  // the tarball at ~230kB instead of ~830kB.
  sourcemap: false,
  clean: true,
  splitting: false,
});

