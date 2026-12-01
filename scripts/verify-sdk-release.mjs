import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageNames = ["sdk", "mcp", "adapters", "cli"];
const manifests = packageNames.map((name) =>
  JSON.parse(readFileSync(path.join(root, "packages", name, "package.json"), "utf8"))
);
const versions = new Set(manifests.map((manifest) => manifest.version));
assert.equal(versions.size, 1, "All Meter SDK packages must have the same version");
const version = manifests[0].version;
assert.match(version, /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/, "Unsupported package version");
const tag = process.env.GITHUB_REF_NAME ?? process.argv[2];
assert.equal(tag, `sdk-v${version}`, `Release tag must be sdk-v${version}`);
for (const [index, manifest] of manifests.entries()) {
  assert.equal(manifest.name, `@meter-mcp/${packageNames[index]}`, "Release package name must match its workspace");
  assert.equal(manifest.private, undefined, `${manifest.name} must be publishable`);
  assert.equal(manifest.publishConfig?.access, "public", `${manifest.name} must publish publicly`);
  assert.equal(manifest.publishConfig?.registry, "https://registry.npmjs.org", `${manifest.name} must target npmjs`);
  assert.equal(manifest.repository?.url, "git+https://github.com/VoxTechnologies/meter-sdk.git", `${manifest.name} repository must match trusted publishing source`);
}
console.log(JSON.stringify({ ok: true, tag, version, packages: manifests.map((manifest) => manifest.name) }, null, 2));
