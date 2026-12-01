import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MeterOnboardingClient, MeterPublicApiClient } from "@meter-mcp/sdk";
import { CliError, loadCliConfig, saveCliConfig } from "../config.js";
import type { CliIo } from "../context.js";

const DEFAULT_BASE_URL = "https://meter-mcp.vercel.app";
const EXAMPLE_TOOL_PRICES = { echo: 1, summarize: 5 };

type OnboardingLike = {
  createService(input: {
    serviceId?: string;
    slug: string;
    name: string;
    integration?: { toolPrices: Record<string, number> };
  }): Promise<{ service: { id: string; name: string }; apiKey: { secret: string } }>;
};

type PublicClientLike = {
  upsertCustomer(input: {
    customerLocalId: string;
    name?: string;
    initialCredits?: number;
  }): Promise<{ apiKey?: string }>;
};

function packageRoot(): string {
  // Walk up to the nearest package.json so this resolves the same whether it runs
  // from src/commands (tsx) or bundled into dist/cli.js (tsup) or an installed
  // node_modules/@meter-mcp/cli — a fixed `../..` depth breaks across those.
  let dir = dirname(fileURLToPath(import.meta.url));
  while (!existsSync(join(dir, "package.json"))) {
    const parent = dirname(dir);
    if (parent === dir) {
      throw new CliError("could not locate the @meter-mcp/cli package root");
    }
    dir = parent;
  }
  return dir;
}

function templatesDir(): string {
  return join(packageRoot(), "templates");
}

export async function runInit(opts: {
  name?: string;
  dir?: string;
  baseUrl?: string;
  onboardingKey?: string;
  useProfile?: string;
  target?: string;
  install?: boolean;
  configPath?: string;
  io: CliIo;
  onboarding?: OnboardingLike;
  publicClient?: PublicClientLike;
  execInstall?: (cwd: string) => void;
}): Promise<void> {
  const io = opts.io;
  const target = opts.target ?? "node";
  if (target !== "node" && target !== "cloudflare") {
    throw new CliError(`unknown target "${target}" (expected "node" or "cloudflare")`);
  }
  const name = (opts.name ?? (await io.prompt("Project name: "))).trim();
  if (!/^[a-z0-9][a-z0-9_-]{1,62}$/.test(name)) {
    throw new CliError("project name must be lowercase alphanumeric with - or _ (2-63 chars)");
  }
  const targetDir = resolve(opts.dir ?? name);
  if (existsSync(targetDir) && (!lstatSync(targetDir).isDirectory() || readdirSync(targetDir).length > 0)) {
    throw new CliError(`target ${targetDir} must be an empty directory`);
  }

  // Resolve service credentials: reuse a profile, or create a service via onboarding.
  let baseUrl: string;
  let serviceId: string;
  let apiKey: string;
  const config = loadCliConfig(opts.configPath);
  if (opts.useProfile) {
    const profile = config.profiles[opts.useProfile];
    if (!profile) throw new CliError(`profile "${opts.useProfile}" not found; run meter login first`);
    ({ baseUrl, serviceId, apiKey } = profile);
  } else {
    baseUrl =
      opts.baseUrl ?? ((await io.prompt(`Meter base URL [${DEFAULT_BASE_URL}]: `)) || DEFAULT_BASE_URL);
    const onboardingKey =
      opts.onboardingKey ??
      process.env.METER_ONBOARDING_KEY ??
      (await io.prompt("Onboarding key: ", { secret: true }));
    if (!onboardingKey) throw new CliError("an onboarding key is required to create a service");
    const onboarding =
      opts.onboarding ?? new MeterOnboardingClient({ baseUrl, onboardingApiKey: onboardingKey });
    const created = await onboarding.createService({
      serviceId: name,
      slug: name,
      name,
      integration: { toolPrices: EXAMPLE_TOOL_PRICES },
    });
    serviceId = created.service.id;
    apiKey = created.apiKey.secret;
    io.out(
      `Created service "${serviceId}" with example tool prices ${JSON.stringify(EXAMPLE_TOOL_PRICES)}.`
    );
  }

  if ([baseUrl, serviceId, apiKey].some((value) => /[\r\n\0]/.test(value))) {
    throw new CliError("Service configuration contains an invalid line break or null byte");
  }
  const customerId = `meter-dev-${randomUUID()}`;
  const directToken = randomBytes(32).toString("hex");
  if (!opts.useProfile) {
    const publicClient = opts.publicClient ??
      new MeterPublicApiClient({ baseUrl, serviceId, serviceApiKey: apiKey, timeoutMs: 30_000 });
    try {
      await publicClient.upsertCustomer({ customerLocalId: customerId, name: customerId, initialCredits: 1000 });
      io.out(`Created development customer "${customerId}" with 1000 credits.`);
    } catch {
      io.err("Could not create the development customer. Set METER_MCP_CUSTOMER_ID to a funded test customer.");
    }
  } else {
    io.out("Set METER_MCP_CUSTOMER_ID to an existing test customer before starting the server.");
  }

  // Scaffold: copy TS files verbatim, expand *.tmpl tokens. Target-specific
  // files (server, package.json, README, tsconfig, gitignore) come from the
  // target's own directory; shared files (env docs) stay at the templates root.
  mkdirSync(join(targetDir, "src"), { recursive: true });
  const templates = templatesDir();
  const base = target === "cloudflare" ? join(templates, "cloudflare") : templates;
  cpSync(join(base, "src", "server.ts"), join(targetDir, "src", "server.ts"));
  cpSync(join(base, "tsconfig.json"), join(targetDir, "tsconfig.json"));
  const tokens: Record<string, string> = {
    __PROJECT_NAME__: name,
    __METER_BASE_URL__: baseUrl,
    __SERVICE_ID__: serviceId,
    __SERVICE_API_KEY__: apiKey,
    __MCP_CUSTOMER_ID__: customerId,
    __MCP_TOKEN__: directToken,
    __JSON_METER_BASE_URL__: JSON.stringify(baseUrl),
    __JSON_SERVICE_ID__: JSON.stringify(serviceId),
  };
  const render = (fromDir: string, from: string, to: string, secret = false) => {
    const template = readFileSync(join(fromDir, from), "utf8");
    const content = template.replace(/__[A-Z_]+__/g, (token) => tokens[token] ?? token);
    writeFileSync(join(targetDir, to), content, secret ? { mode: 0o600, flag: "wx" } : undefined);
  };
  render(base, "package.json.tmpl", "package.json");
  render(base, "gitignore.tmpl", ".gitignore");
  render(base, "README.md.tmpl", "README.md");
  render(templates, "env.example.tmpl", ".env.example");
  if (target === "cloudflare") render(base, "wrangler.jsonc.tmpl", "wrangler.jsonc");

  const secretFile = target === "cloudflare" ? ".dev.vars" : ".env";
  try {
    if (opts.install !== false) {
      const install =
        opts.execInstall ??
        ((cwd: string) => {
          const result = spawnSync("npm", ["install", "--ignore-scripts"], { cwd, stdio: "inherit" });
          if (result.status !== 0) throw new CliError("npm install failed");
        });
      install(targetDir);
    }
  } finally {
    // Keep one-time onboarding credentials recoverable if installation fails.
    config.profiles[name] = { baseUrl, serviceId, apiKey };
    config.activeProfile = name;
    saveCliConfig(config, opts.configPath);
    if (target === "cloudflare") render(base, "dev-vars.tmpl", secretFile, true);
    else render(templates, "env.tmpl", secretFile, true);
  }

  io.out("");
  io.out(`Done. Next steps:`);
  io.out(`  cd ${relative(process.cwd(), targetDir) || "."}`);
  io.out(`  npm run dev`);
  io.out(`  Load METER_MCP_TOKEN from ${secretFile}, then run:`);
  io.out(`  meter call echo --customer ${customerId} --url http://127.0.0.1:8787/mcp --args '{"text":"hi"}'`);
  io.out(`  meter events tail`);
  if (target === "cloudflare") {
    io.out("");
    io.out(`Deploy:`);
    io.out(`  npx wrangler secret put METER_SERVICE_API_KEY   # paste the key from .dev.vars`);
    io.out(`  Set METER_MCP_TOKEN and METER_MCP_CUSTOMER_ID, then configure a protected route before deploying.`);
  }
}
