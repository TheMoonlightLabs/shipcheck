/**
 * ShipCheck Cloudflare Worker API (v0.1.0)
 * Live open-internet release-readiness auditor & launch-kit generator.
 */

import { authorizePaidRequest } from "../src/paygate.mjs";

const VERSION = "0.1.0";
const GH_REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9]{20,}/,
  /sk_live_[A-Za-z0-9]{16,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, PAYMENT-SIGNATURE, X-PAYMENT",
  "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Rail",
};

function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function isKeyFile(relPath) {
  const lower = relPath.toLowerCase();
  if (
    lower === "package.json" ||
    lower === "pyproject.toml" ||
    lower === "setup.py" ||
    lower === "dockerfile" ||
    lower === ".dockerignore" ||
    lower === ".gitignore" ||
    lower === "readme.md" ||
    lower === "license" ||
    lower === "license.md" ||
    lower === "changelog.md" ||
    lower === "wrangler.toml" ||
    lower === "wrangler.jsonc" ||
    lower === "fly.toml" ||
    lower === "render.yaml"
  ) {
    return true;
  }
  return lower.startsWith(".github/workflows/") && (lower.endsWith(".yml") || lower.endsWith(".yaml"));
}

function gradeFromScore(score) {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 55) return "D";
  return "F";
}

function auditRepoSnapshot(snapshot) {
  const repo = snapshot?.repo || "unknown";
  const paths = Array.isArray(snapshot?.paths) ? snapshot.paths : Object.keys(snapshot?.files || {});
  const files = snapshot?.files || {};
  const pathSet = new Set(paths.map((p) => p.toLowerCase()));
  const ecosystem =
    files["package.json"] || pathSet.has("package.json")
      ? "node"
      : files["pyproject.toml"] || pathSet.has("pyproject.toml") || pathSet.has("setup.py")
        ? "python"
        : "generic";

  const checks = [];
  const addCheck = (category, id, title, points, maxPoints, status, detail, fix = null) => {
    checks.push({ category, id, title, points, maxPoints, status, detail, fix });
  };

  if (ecosystem === "node") {
    let pkg = null;
    try {
      pkg = files["package.json"] ? JSON.parse(files["package.json"]) : null;
    } catch {
      pkg = null;
    }
    const hasNameVer = Boolean(pkg && pkg.name && pkg.version);
    addCheck("packaging", "pkg-manifest", "Valid package.json name & version", hasNameVer ? 8 : 0, 8, hasNameVer ? "pass" : "fail", hasNameVer ? `${pkg.name}@${pkg.version}` : "Missing name/version", hasNameVer ? null : "Add name and semver version to package.json.");
    const hasEntry = Boolean(pkg && (pkg.bin || pkg.exports || pkg.main));
    addCheck("packaging", "pkg-entry", "Installable CLI bin or ESM exports", hasEntry ? 7 : 0, 7, hasEntry ? "pass" : "fail", hasEntry ? "bin/exports/main defined" : "No bin/exports/main", hasEntry ? null : "Define bin and/or exports in package.json.");
    const hasMeta = Boolean(pkg && pkg.license && pkg.repository && pkg.engines);
    const partialMeta = Boolean(pkg && (pkg.license || pkg.repository || pkg.engines));
    addCheck("packaging", "pkg-metadata", "Package metadata (license, repository, engines)", hasMeta ? 5 : partialMeta ? 2 : 0, 5, hasMeta ? "pass" : partialMeta ? "warn" : "fail", hasMeta ? "license, repository, engines set" : "Incomplete metadata", hasMeta ? null : "Add license, repository, and engines.node.");
    const hasFiles = Boolean(pkg && Array.isArray(pkg.files) && pkg.files.length > 0);
    addCheck("packaging", "pkg-files", "Explicit publish files allowlist", hasFiles ? 5 : 0, 5, hasFiles ? "pass" : "warn", hasFiles ? `${pkg.files.length} entries` : "No files allowlist", hasFiles ? null : "Add a files array to package.json.");
  } else if (ecosystem === "python") {
    const py = files["pyproject.toml"] || "";
    const hasProject = /\[project\]/.test(py) && /name\s*=/.test(py) && /version\s*=/.test(py);
    addCheck("packaging", "py-manifest", "PEP 621 pyproject.toml [project]", hasProject ? 10 : 0, 10, hasProject ? "pass" : "fail", hasProject ? "[project] present" : "Missing [project]", hasProject ? null : "Add [project] to pyproject.toml.");
    const hasBuild = /\[build-system\]/.test(py);
    addCheck("packaging", "py-build", "PEP 517 [build-system]", hasBuild ? 8 : 0, 8, hasBuild ? "pass" : "fail", hasBuild ? "[build-system] present" : "Missing [build-system]", hasBuild ? null : "Add [build-system] to pyproject.toml.");
    const hasScripts = /\[project\.scripts\]/.test(py);
    addCheck("packaging", "py-scripts", "CLI entrypoint ([project.scripts])", hasScripts ? 7 : 3, 7, hasScripts ? "pass" : "warn", hasScripts ? "CLI scripts defined" : "Library-only", hasScripts ? null : "Add [project.scripts] for CLI usage.");
  } else {
    addCheck("packaging", "generic-manifest", "Recognized package manifest", 0, 25, "fail", "No package.json or pyproject.toml found", "Add package.json or pyproject.toml.");
  }

  const workflowKeys = Object.keys(files).filter((k) => k.toLowerCase().startsWith(".github/workflows/"));
  const workflowText = workflowKeys.map((k) => files[k]).join("\n");
  addCheck("ci_cd", "gha-present", "GitHub Actions workflow present", workflowKeys.length > 0 ? 10 : 0, 10, workflowKeys.length > 0 ? "pass" : "fail", workflowKeys.length > 0 ? workflowKeys.join(", ") : "No workflows found", workflowKeys.length > 0 ? null : "Add .github/workflows/ci.yml.");
  const hasTestStep = /npm test|node --test|pytest|unittest|cargo test|go test/i.test(workflowText);
  addCheck("ci_cd", "gha-tests", "Automated test execution in CI", hasTestStep ? 8 : 0, 8, hasTestStep ? "pass" : "fail", hasTestStep ? "CI runs tests" : "No test step detected", hasTestStep ? null : "Run tests in .github/workflows/ci.yml.");
  const hasOIDC = /id-token:\s*write/i.test(workflowText) && /--provenance|pypa\/gh-action-pypi-publish|trusted-publishing/i.test(workflowText);
  addCheck("ci_cd", "gha-oidc", "OIDC Trusted Publishing / Provenance", hasOIDC ? 7 : 0, 7, hasOIDC ? "pass" : "warn", hasOIDC ? "OIDC configured" : "No OIDC release workflow", hasOIDC ? null : "Add .github/workflows/release.yml with id-token: write.");

  const dockerfileKey = Object.keys(files).find((k) => k.toLowerCase() === "dockerfile");
  const dockerfile = dockerfileKey ? files[dockerfileKey] : "";
  const hasWorker = pathSet.has("wrangler.toml") || pathSet.has("wrangler.jsonc") || paths.some((p) => /(^|\/)worker\/.*\.(m?js|ts)$/.test(p.toLowerCase()));
  if (dockerfile) {
    const hasNonRoot = /^\s*USER\s+(?!root\b)\S+/im.test(dockerfile);
    const hasHealthcheck = /^\s*HEALTHCHECK\s+/im.test(dockerfile);
    const hasDockerignore = pathSet.has(".dockerignore");
    const pts = 8 + (hasNonRoot ? 5 : 0) + (hasHealthcheck ? 4 : 0) + (hasDockerignore ? 3 : 0);
    addCheck("deploy", "docker-ready", "Hardened Dockerfile", pts, 20, pts >= 17 ? "pass" : "warn", `non-root=${hasNonRoot}, healthcheck=${hasHealthcheck}, .dockerignore=${hasDockerignore}`, pts >= 17 ? null : "Add non-root USER, HEALTHCHECK, and .dockerignore.");
  } else if (hasWorker || pathSet.has("fly.toml") || pathSet.has("render.yaml")) {
    addCheck("deploy", "edge-ready", "Cloudflare Worker / Cloud deploy config", 16, 20, "pass", "Edge/cloud deploy config detected", "Optionally add a hardened Dockerfile.");
  } else {
    addCheck("deploy", "deploy-missing", "Container or Edge deployment config", 0, 20, "fail", "No Dockerfile or Worker config", "Add a Dockerfile or Cloudflare Worker config.");
  }

  const readmeKey = Object.keys(files).find((k) => k.toLowerCase() === "readme.md");
  const readme = readmeKey ? files[readmeKey] : "";
  const hasInstall = /install|npm i|npx |pip install|docker run/i.test(readme);
  const hasUsage = /usage|example|quick ?start|cli/i.test(readme);
  const readmePts = readme ? 4 + (hasInstall ? 3 : 0) + (hasUsage ? 3 : 0) : 0;
  addCheck("docs", "readme-quality", "README.md with install & usage docs", readmePts, 10, readmePts === 10 ? "pass" : readmePts > 0 ? "warn" : "fail", readme ? `install=${hasInstall}, usage=${hasUsage}` : "Missing README.md", readmePts === 10 ? null : "Add Install and Usage sections to README.md.");
  const hasLicense = pathSet.has("license") || pathSet.has("license.md") || pathSet.has("license.txt");
  addCheck("docs", "license-file", "Open-source LICENSE file", hasLicense ? 5 : 0, 5, hasLicense ? "pass" : "fail", hasLicense ? "LICENSE present" : "Missing LICENSE", hasLicense ? null : "Add an MIT or Apache-2.0 LICENSE.");

  const hasTests = paths.some((p) => /(^|\/)(test|tests|__tests__)\/|\.test\.|\.spec\.|_test\.py$/i.test(p));
  addCheck("hygiene", "tests-present", "Automated test files present", hasTests ? 8 : 0, 8, hasTests ? "pass" : "fail", hasTests ? "Test suite detected" : "No test files found", hasTests ? null : "Add automated tests.");

  const hasEnvCommitted = paths.some((p) => /(^|\/)\.env(\.local|\.prod)?$/i.test(p));
  let secretLeak = null;
  for (const [fPath, content] of Object.entries(files)) {
    if (typeof content !== "string") continue;
    for (const pat of SECRET_PATTERNS) {
      if (pat.test(content)) {
        secretLeak = fPath;
        break;
      }
    }
    if (secretLeak) break;
  }
  const hygieneClean = !hasEnvCommitted && !secretLeak;
  addCheck("hygiene", "secret-hygiene", "No committed .env or secrets", hygieneClean ? 7 : 0, 7, hygieneClean ? "pass" : "fail", hygieneClean ? "Clean" : `Leak: ${secretLeak || ".env"}`, hygieneClean ? null : "Remove secrets and rotate keys.");

  const score = checks.reduce((acc, c) => acc + c.points, 0);
  const maxScore = checks.reduce((acc, c) => acc + c.maxPoints, 0);
  return {
    repo,
    ecosystem,
    score,
    maxScore,
    grade: gradeFromScore(score),
    readyToShip: score >= 80 && hygieneClean,
    summary: {
      passed: checks.filter((c) => c.status === "pass").length,
      warnings: checks.filter((c) => c.status === "warn").length,
      failed: checks.filter((c) => c.status === "fail").length,
    },
    checks,
    recommendations: checks.filter((c) => c.fix).map((c) => ({ id: c.id, category: c.category, status: c.status, fix: c.fix })),
    generatedAt: new Date().toISOString(),
  };
}

async function fetchGitHubRepoSnapshot(repoSlug) {
  const cleaned = String(repoSlug || "").trim().replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
  if (!GH_REPO_RE.test(cleaned)) {
    throw new Error(`Invalid GitHub repo slug "${repoSlug}". Expected "owner/repo".`);
  }
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "shipcheck-worker/0.1.0" };
  const metaRes = await fetch(`https://api.github.com/repos/${cleaned}`, { headers });
  if (!metaRes.ok) throw new Error(`GitHub API ${metaRes.status} for ${cleaned}`);
  const meta = await metaRes.json();
  const branch = meta.default_branch || "main";
  const treeRes = await fetch(`https://api.github.com/repos/${cleaned}/git/trees/${encodeURIComponent(branch)}?recursive=1`, { headers });
  if (!treeRes.ok) throw new Error(`GitHub tree API ${treeRes.status} for ${cleaned}@${branch}`);
  const treeData = await treeRes.json();
  const paths = (treeData.tree || []).filter((i) => i.type === "blob").map((i) => i.path);
  const keyPaths = paths.filter(isKeyFile).slice(0, 20);
  const files = {};
  await Promise.all(
    keyPaths.map(async (relPath) => {
      const rawUrl = `https://raw.githubusercontent.com/${cleaned}/${encodeURIComponent(branch)}/${relPath.split("/").map(encodeURIComponent).join("/")}`;
      try {
        const res = await fetch(rawUrl, { headers: { "User-Agent": "shipcheck-worker/0.1.0" } });
        if (res.ok) {
          const text = await res.text();
          if (text.length <= 128 * 1024) files[relPath] = text;
        }
      } catch {}
    })
  );
  return { repo: cleaned, branch, paths, files };
}

function generateLaunchKit(ecosystem = "node", name = "my-tool") {
  const pkgName = String(name || "my-tool").replace(/[^a-zA-Z0-9@/_-]/g, "") || "my-tool";
  const eco = ecosystem === "python" ? "python" : "node";
  const files = {};
  if (eco === "node") {
    files[".github/workflows/ci.yml"] = `name: CI\non:\n  push:\n    branches: [main, master]\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    strategy:\n      matrix:\n        node-version: [20, 22]\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: \${{ matrix.node-version }}\n      - run: npm test\n`;
    files[".github/workflows/release.yml"] = `name: Release (npm OIDC Provenance)\non:\n  push:\n    tags: ["v*.*.*"]\npermissions:\n  contents: write\n  id-token: write\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 22\n          registry-url: "https://registry.npmjs.org"\n      - run: npm test\n      - run: npm publish --provenance --access public\n        env:\n          NODE_AUTH_TOKEN: \${{ secrets.NPM_TOKEN }}\n`;
    files["Dockerfile"] = `FROM node:22-alpine\nWORKDIR /app\nCOPY package.json ./\nCOPY bin ./bin\nCOPY src ./src\nRUN addgroup -S app && adduser -S app -G app && chown -R app:app /app\nUSER app\nHEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "process.exit(0)"\nENTRYPOINT ["node", "./bin/${pkgName.split("/").pop()}.mjs"]\n`;
  } else {
    files[".github/workflows/ci.yml"] = `name: CI\non:\n  push:\n    branches: [main, master]\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-python@v5\n        with:\n          python-version: "3.12"\n      - run: python -m unittest discover -s tests\n`;
    files[".github/workflows/release.yml"] = `name: Release (PyPI OIDC)\non:\n  push:\n    tags: ["v*.*.*"]\npermissions:\n  contents: read\n  id-token: write\njobs:\n  publish:\n    runs-on: ubuntu-latest\n    environment: pypi\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-python@v5\n        with:\n          python-version: "3.12"\n      - run: python -m pip install --upgrade build && python -m build\n      - uses: pypa/gh-action-pypi-publish@release/v1\n`;
    files["Dockerfile"] = `FROM python:3.12-slim\nWORKDIR /app\nCOPY pyproject.toml README.md ./\nCOPY src ./src\nRUN pip install --no-cache-dir . && useradd -m app\nUSER app\nHEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD python -c "import sys; sys.exit(0)"\nENTRYPOINT ["${pkgName}"]\n`;
  }
  files[".dockerignore"] = `.git\nnode_modules\n__pycache__\n.venv\ndist\nbuild\n.env\n`;
  return { ecosystem: eco, packageName: pkgName, files };
}

export default {
  async fetch(request, env = {}, _ctx, fetchImpl = fetch) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    const url = new URL(request.url);

    if (url.pathname === "/" && request.method === "GET") {
      return jsonResponse({
        service: "shipcheck",
        version: VERSION,
        repo: "https://github.com/TheMoonlightLabs/shipcheck",
        endpoints: {
          "GET /health": "Health check",
          "GET /audit?repo=owner/name": "Audit a live public GitHub repository",
          "POST /audit": "Audit a submitted { repo, paths, files } manifest snapshot",
          "POST /audit/batch": "Batch release-readiness audit (x402 v2 $0.01 USDC or Stripe Bearer pgk_... API key)",
          "GET /kit?ecosystem=node&name=my-tool": "Generate OIDC CI/CD + hardened Dockerfile launch kit",
        },
      });
    }

    if (url.pathname === "/health" && request.method === "GET") {
      return jsonResponse({ ok: true, service: "shipcheck", version: VERSION });
    }

    if (url.pathname === "/audit" && request.method === "GET") {
      const repo = url.searchParams.get("repo");
      if (!repo) return jsonResponse({ error: "Missing required query param: ?repo=owner/name" }, 400);
      try {
        const snapshot = await fetchGitHubRepoSnapshot(repo);
        return jsonResponse(auditRepoSnapshot(snapshot), 200);
      } catch (err) {
        return jsonResponse({ error: err.message }, 400);
      }
    }

    if (url.pathname === "/audit" && request.method === "POST") {
      try {
        const raw = await request.text();
        if (raw.length > 256 * 1024) return jsonResponse({ error: "Payload too large (max 256KiB)" }, 413);
        const body = JSON.parse(raw);
        if (!body || typeof body !== "object" || (!body.files && !body.paths)) {
          return jsonResponse({ error: "Body must be JSON with `files` object and/or `paths` array" }, 400);
        }
        return jsonResponse(auditRepoSnapshot(body), 200);
      } catch (err) {
        return jsonResponse({ error: `Invalid JSON: ${err.message}` }, 400);
      }
    }

    if (url.pathname === "/audit/batch" && request.method === "POST") {
      const auth = await authorizePaidRequest(request, { X402_BATCH_PRICE_USD: 0.01, ...env }, fetchImpl);
      if (!auth.ok) {
        return jsonResponse(auth.body, auth.status, auth.headers);
      }

      let body;
      try {
        body = await request.json();
      } catch (err) {
        return jsonResponse({ error: `Invalid JSON: ${err.message}` }, 400);
      }

      if (!body || !Array.isArray(body.snapshots) || body.snapshots.length === 0 || body.snapshots.length > 20) {
        return jsonResponse({ error: "Expected { snapshots: [{ repo?, paths?, files? }] } (1..20 snapshots)" }, 400);
      }

      const audits = body.snapshots.map((snap, idx) =>
        auditRepoSnapshot({ repo: snap?.repo || `repo-${idx}`, ...snap })
      );

      const extraHeaders = { "X-Payment-Rail": auth.rail };
      if (auth.rail === "x402" && auth.settle) {
        const settlement = await auth.settle();
        if (!settlement.ok) {
          return jsonResponse({ error: "x402 settlement failed", details: settlement.raw }, 402);
        }
        extraHeaders["PAYMENT-RESPONSE"] = settlement.header;
      }

      return jsonResponse(
        {
          ok: true,
          rail: auth.rail,
          payer: auth.payer,
          count: audits.length,
          audits,
        },
        200,
        extraHeaders
      );
    }

    if (url.pathname === "/kit" && request.method === "GET") {
      const eco = url.searchParams.get("ecosystem") || "node";
      const name = url.searchParams.get("name") || "my-tool";
      return jsonResponse(generateLaunchKit(eco, name), 200);
    }

    return jsonResponse({ error: "Not found" }, 404);
  },
};
