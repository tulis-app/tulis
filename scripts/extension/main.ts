import { relative, resolve } from "node:path";
import { bundleExtension, REPO_ROOT } from "./bundle.ts";

const { extension, engine } = await bundleExtension();
const outputs = { ...extension.outputs, ...engine.outputs };

for (const [path, { bytes }] of Object.entries(outputs)) {
  const name = relative(REPO_ROOT, resolve(REPO_ROOT, path));
  console.log(`${(bytes / 1024).toFixed(1).padStart(8)} KB  ${name}`);
}
