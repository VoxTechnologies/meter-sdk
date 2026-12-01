import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInit } from "../src/commands/init.js";
import worker from "../templates/cloudflare/src/server.js";

const mocks = () => ({
  onboarding: {
    createService: async () => ({
      service: { id: "wx", name: "wx" },
      apiKey: { secret: "sk_new" },
    }),
  },
  publicClient: {
    upsertCustomer: async () => ({ apiKey: "cust_sk_test" }),
  },
  io: { out: () => {}, err: () => {}, prompt: async () => "" },
});

test("init --target cloudflare scaffolds a Workers project", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "meter-init-cf-"));
  const configFile = join(workDir, "config.json");
  const projectDir = join(workDir, "wx");
  const m = mocks();

  await runInit({
    name: "wx",
    dir: projectDir,
    baseUrl: "https://meter.example",
    onboardingKey: "ok_test",
    target: "cloudflare",
    install: false,
    configPath: configFile,
    io: m.io,
    onboarding: m.onboarding,
    publicClient: m.publicClient,
  });

  // Workers entry, not a node http server.
  const server = readFileSync(join(projectDir, "src", "server.ts"), "utf8");
  assert.match(server, /export default/);
  assert.match(server, /WebStandardStreamableHTTPServerTransport/);
  assert.doesNotMatch(server, /node:http/);

  // wrangler config, token-expanded.
  assert.ok(existsSync(join(projectDir, "wrangler.jsonc")));
  const wrangler = readFileSync(join(projectDir, "wrangler.jsonc"), "utf8");
  assert.match(wrangler, /"name":\s*"wx"/);
  assert.match(wrangler, /nodejs_compat/);
  assert.match(wrangler, /"METER_API_URL":\s*"https:\/\/meter\.example"/);
  // The service API key is a secret — it must NOT be baked into wrangler.jsonc.
  assert.doesNotMatch(wrangler, /sk_new/);

  // package.json wires wrangler.
  const pkg = JSON.parse(readFileSync(join(projectDir, "package.json"), "utf8"));
  assert.equal(pkg.name, "wx");
  assert.equal(pkg.scripts.deploy, "wrangler deploy");
  assert.ok(pkg.devDependencies.wrangler);
  assert.ok(!pkg.dependencies.tsx);

  // The secret lands in .dev.vars (wrangler dev reads it) and is gitignored.
  const devVars = readFileSync(join(projectDir, ".dev.vars"), "utf8");
  assert.match(devVars, /METER_SERVICE_API_KEY=sk_new/);
  assert.match(devVars, /^METER_MCP_TOKEN=[a-f0-9]{64}$/m);
  assert.equal(statSync(join(projectDir, ".dev.vars")).mode & 0o777, 0o600);
  const gitignore = readFileSync(join(projectDir, ".gitignore"), "utf8");
  assert.match(gitignore, /\.dev\.vars/);
  assert.match(gitignore, /\.wrangler/);
});

test("init defaults to the node target", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "meter-init-node-"));
  const projectDir = join(workDir, "nx");
  const m = mocks();

  await runInit({
    name: "nx",
    dir: projectDir,
    baseUrl: "https://meter.example",
    onboardingKey: "ok_test",
    install: false,
    configPath: join(workDir, "config.json"),
    io: m.io,
    onboarding: m.onboarding,
    publicClient: m.publicClient,
  });

  const server = readFileSync(join(projectDir, "src", "server.ts"), "utf8");
  assert.match(server, /node:http/);
  assert.ok(!existsSync(join(projectDir, "wrangler.jsonc")));
});

test("the generated Worker binds a development credential to its configured buyer", async () => {
  const env = {
    METER_API_URL: "https://meter.example",
    METER_SERVICE_ID: "wx",
    METER_SERVICE_API_KEY: "synthetic",
    METER_MCP_CUSTOMER_ID: "local-buyer",
    METER_MCP_TOKEN: "a".repeat(64),
  };
  const endpoint = "https://worker.example/mcp";
  const unsigned = await worker.fetch(new Request(endpoint, { method: "POST" }), env);
  assert.equal(unsigned.status, 401);
  const otherBuyer = await worker.fetch(new Request(endpoint, {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.METER_MCP_TOKEN}`,
      "x-customer-id": "different-buyer",
    },
  }), env);
  assert.equal(otherBuyer.status, 403);
});
