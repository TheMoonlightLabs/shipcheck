import fs from "node:fs";
import path from "node:path";

const IGNORE_DIRS = new Set([
  ".git",
  "node_modules",
  "__pycache__",
  ".venv",
  "venv",
  "dist",
  "build",
  ".pytest_cache",
]);

const SECRET_PATTERNS = [
  /ghp_[A-Za-z0-9]{20,}/,
  /sk_live_[A-Za-z0-9]{16,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
];

/**
 * Recursively collect relative file paths and contents for key files from a local directory.
 */
export function collectLocalRepo(rootDir) {
  const absRoot = path.resolve(rootDir);
  const allPaths = [];
  const fileContents = {};

  function walk(dir, depth = 0) {
    if (depth > 5) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (IGNORE_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(absRoot, full).split(path.sep).join("/");
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        allPaths.push(rel);
        if (isKeyFile(rel)) {
          try {
            const stat = fs.statSync(full);
            if (stat.size <= 128 * 1024) {
              fileContents[rel] = fs.readFileSync(full, "utf8");
            }
          } catch {
            // ignore unreadable files
          }
        }
      }
    }
  }

  walk(absRoot);
  return {
    repo: path.basename(absRoot),
    paths: allPaths.sort(),
    files: fileContents,
  };
}

export function isKeyFile(relPath) {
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
    lower === "render.yaml" ||
    lower === "openapi.yaml" ||
    lower === "openapi.json"
  ) {
    return true;
  }
  if (lower.startsWith(".github/workflows/") && (lower.endsWith(".yml") || lower.endsWith(".yaml"))) {
    return true;
  }
  return false;
}

function detectEcosystem(paths, files) {
  if (files["package.json"] || paths.includes("package.json")) return "node";
  if (files["pyproject.toml"] || paths.includes("pyproject.toml") || paths.includes("setup.py")) return "python";
  if (paths.includes("Cargo.toml")) return "rust";
  if (paths.includes("go.mod")) return "go";
  return "generic";
}

function gradeFromScore(score) {
  if (score >= 90) return "A";
  if (score >= 80) return "B";
  if (score >= 70) return "C";
  if (score >= 55) return "D";
  return "F";
}

/**
 * Audit a repository snapshot { repo, paths, files } for open-internet release readiness.
 * Pure function — works identically in Node.js CLI and Cloudflare Workers.
 */
export function auditRepoSnapshot(snapshot) {
  const repo = snapshot?.repo || "unknown";
  const paths = Array.isArray(snapshot?.paths) ? snapshot.paths : Object.keys(snapshot?.files || {});
  const files = snapshot?.files || {};
  const pathSet = new Set(paths.map((p) => p.toLowerCase()));
  const ecosystem = detectEcosystem(paths, files);

  const checks = [];
  const addCheck = (category, id, title, points, maxPoints, status, detail, fix = null) => {
    checks.push({ category, id, title, points, maxPoints, status, detail, fix });
  };

  // 1. PACKAGING & CLI (25 pts)
  if (ecosystem === "node") {
    let pkg = null;
    try {
      pkg = files["package.json"] ? JSON.parse(files["package.json"]) : null;
    } catch {
      pkg = null;
    }
    if (pkg && pkg.name && pkg.version) {
      addCheck("packaging", "pkg-manifest", "Valid package.json name & version", 8, 8, "pass", `${pkg.name}@${pkg.version}`);
    } else {
      addCheck("packaging", "pkg-manifest", "Valid package.json name & version", 0, 8, "fail", "Missing or invalid package.json name/version", "Add name and semver version to package.json.");
    }

    const hasEntry = Boolean(pkg && (pkg.bin || pkg.exports || pkg.main));
    addCheck(
      "packaging",
      "pkg-entry",
      "Installable CLI bin or ESM exports",
      hasEntry ? 7 : 0,
      7,
      hasEntry ? "pass" : "fail",
      hasEntry ? "bin/exports/main defined" : "No bin, exports, or main entrypoint",
      hasEntry ? null : "Define `bin` for CLI installability and/or `exports` for library imports."
    );

    const hasMeta = Boolean(pkg && pkg.license && pkg.repository && pkg.engines);
    const partialMeta = Boolean(pkg && (pkg.license || pkg.repository || pkg.engines));
    addCheck(
      "packaging",
      "pkg-metadata",
      "Package metadata (license, repository, engines)",
      hasMeta ? 5 : partialMeta ? 2 : 0,
      5,
      hasMeta ? "pass" : partialMeta ? "warn" : "fail",
      hasMeta ? "license, repository, and engines set" : "Missing one or more of license, repository, engines",
      hasMeta ? null : "Add `license`, `repository`, and `engines.node` to package.json."
    );

    const hasFiles = Boolean(pkg && Array.isArray(pkg.files) && pkg.files.length > 0);
    addCheck(
      "packaging",
      "pkg-files",
      "Explicit publish files allowlist",
      hasFiles ? 5 : 0,
      5,
      hasFiles ? "pass" : "warn",
      hasFiles ? `files allowlist (${pkg.files.length} entries)` : "No `files` array in package.json (risk of publishing junk)",
      hasFiles ? null : "Add a `files` array to package.json to control published tarball contents."
    );
  } else if (ecosystem === "python") {
    const py = files["pyproject.toml"] || "";
    const hasProject = /\[project\]/.test(py) && /name\s*=/.test(py) && /version\s*=/.test(py);
    addCheck(
      "packaging",
      "py-manifest",
      "PEP 621 pyproject.toml [project]",
      hasProject ? 10 : 0,
      10,
      hasProject ? "pass" : "fail",
      hasProject ? "pyproject.toml [project] name & version present" : "Missing PEP 621 [project] metadata",
      hasProject ? null : "Add [project] with name, version, description, and requires-python in pyproject.toml."
    );
    const hasBuild = /\[build-system\]/.test(py);
    addCheck(
      "packaging",
      "py-build",
      "PEP 517 [build-system]",
      hasBuild ? 8 : 0,
      8,
      hasBuild ? "pass" : "fail",
      hasBuild ? "[build-system] configured" : "Missing [build-system] in pyproject.toml",
      hasBuild ? null : "Add [build-system] (e.g. hatchling or setuptools) to pyproject.toml."
    );
    const hasScripts = /\[project\.scripts\]/.test(py);
    addCheck(
      "packaging",
      "py-scripts",
      "CLI entrypoint ([project.scripts])",
      hasScripts ? 7 : 3,
      7,
      hasScripts ? "pass" : "warn",
      hasScripts ? "CLI script entrypoint defined" : "No [project.scripts] CLI entrypoint (library-only)",
      hasScripts ? null : "Add [project.scripts] if this tool should be runnable from the terminal."
    );
  } else {
    addCheck(
      "packaging",
      "generic-manifest",
      "Recognized package manifest",
      0,
      25,
      "fail",
      "No package.json or pyproject.toml found",
      "Add package.json (Node) or pyproject.toml (Python) for public package distribution."
    );
  }

  // 2. CI/CD & OIDC TRUSTED PUBLISHING (25 pts)
  const workflowKeys = Object.keys(files).filter((k) =>
    k.toLowerCase().startsWith(".github/workflows/")
  );
  const workflowText = workflowKeys.map((k) => files[k]).join("\n");
  const hasCI = workflowKeys.length > 0;
  addCheck(
    "ci_cd",
    "gha-present",
    "GitHub Actions workflow present",
    hasCI ? 10 : 0,
    10,
    hasCI ? "pass" : "fail",
    hasCI ? `${workflowKeys.length} workflow(s): ${workflowKeys.join(", ")}` : "No .github/workflows/*.yml found",
    hasCI ? null : "Run `shipcheck init` to generate .github/workflows/ci.yml."
  );

  const hasTestStep = /npm test|node --test|pytest|unittest|cargo test|go test/i.test(workflowText);
  addCheck(
    "ci_cd",
    "gha-tests",
    "Automated test execution in CI",
    hasTestStep ? 8 : 0,
    8,
    hasTestStep ? "pass" : "fail",
    hasTestStep ? "CI runs automated test suite" : "No test command detected in workflows",
    hasTestStep ? null : "Add a test step (e.g. `npm test` or `pytest`) to .github/workflows/ci.yml."
  );

  const hasOIDC =
    /id-token:\s*write/i.test(workflowText) &&
    (/--provenance|pypa\/gh-action-pypi-publish|trusted-publishing/i.test(workflowText));
  addCheck(
    "ci_cd",
    "gha-oidc",
    "OIDC Trusted Publishing / Provenance release workflow",
    hasOIDC ? 7 : 0,
    7,
    hasOIDC ? "pass" : "warn",
    hasOIDC ? "OIDC id-token: write + provenance/PyPI trusted publish configured" : "No OIDC trusted publishing workflow detected",
    hasOIDC ? null : "Add .github/workflows/release.yml with `id-token: write` for tokenless npm provenance or PyPI trusted publishing."
  );

  // 3. CONTAINER & EDGE DEPLOY READINESS (20 pts)
  const dockerfileKey = Object.keys(files).find((k) => k.toLowerCase() === "dockerfile");
  const dockerfile = dockerfileKey ? files[dockerfileKey] : "";
  const hasWorker =
    pathSet.has("wrangler.toml") ||
    pathSet.has("wrangler.jsonc") ||
    paths.some((p) => /(^|\/)worker\/.*\.(m?js|ts)$/.test(p.toLowerCase()));
  const hasCloudConfig = pathSet.has("fly.toml") || pathSet.has("render.yaml");

  if (dockerfile) {
    const hasNonRoot = /^\s*USER\s+(?!root\b)\S+/im.test(dockerfile);
    const hasHealthcheck = /^\s*HEALTHCHECK\s+/im.test(dockerfile);
    const hasDockerignore = pathSet.has(".dockerignore");
    const pts = 8 + (hasNonRoot ? 5 : 0) + (hasHealthcheck ? 4 : 0) + (hasDockerignore ? 3 : 0);
    addCheck(
      "deploy",
      "docker-ready",
      "Hardened Dockerfile (non-root USER, HEALTHCHECK, .dockerignore)",
      pts,
      20,
      pts >= 17 ? "pass" : "warn",
      `Dockerfile present (non-root=${hasNonRoot}, healthcheck=${hasHealthcheck}, .dockerignore=${hasDockerignore})`,
      pts >= 17 ? null : "Add non-root USER, HEALTHCHECK, and .dockerignore to harden container image."
    );
  } else if (hasWorker || hasCloudConfig) {
    addCheck(
      "deploy",
      "edge-ready",
      "Cloudflare Worker / Cloud deploy config",
      16,
      20,
      "pass",
      hasWorker ? "Cloudflare Worker entrypoint/config detected" : "Cloud deploy config (fly.toml/render.yaml) detected",
      "Optionally add a hardened Dockerfile for self-hosted container distribution."
    );
  } else {
    addCheck(
      "deploy",
      "deploy-missing",
      "Container or Edge deployment config",
      0,
      20,
      "fail",
      "No Dockerfile, Cloudflare Worker, fly.toml, or render.yaml found",
      "Add a hardened Dockerfile or Cloudflare Worker config so humans can deploy immediately."
    );
  }

  // 4. DOCS & LICENSING (15 pts)
  const readmeKey = Object.keys(files).find((k) => k.toLowerCase() === "readme.md");
  const readme = readmeKey ? files[readmeKey] : "";
  const hasInstall = /install|npm i|npx |pip install|docker run/i.test(readme);
  const hasUsage = /usage|example|quick ?start|cli/i.test(readme);
  const readmePts = readme ? 4 + (hasInstall ? 3 : 0) + (hasUsage ? 3 : 0) : 0;
  addCheck(
    "docs",
    "readme-quality",
    "README.md with install & usage docs",
    readmePts,
    10,
    readmePts === 10 ? "pass" : readmePts > 0 ? "warn" : "fail",
    readme ? `README.md present (install=${hasInstall}, usage=${hasUsage})` : "Missing README.md",
    readmePts === 10 ? null : "Include clear Install and Usage/Quickstart sections in README.md."
  );

  const hasLicense = pathSet.has("license") || pathSet.has("license.md") || pathSet.has("license.txt");
  addCheck(
    "docs",
    "license-file",
    "Open-source LICENSE file",
    hasLicense ? 5 : 0,
    5,
    hasLicense ? "pass" : "fail",
    hasLicense ? "LICENSE file present" : "Missing LICENSE file",
    hasLicense ? null : "Add an MIT or Apache-2.0 LICENSE file."
  );

  // 5. TESTS & SECURITY HYGIENE (15 pts)
  const hasTests = paths.some((p) => /(^|\/)(test|tests|__tests__)\/|\.test\.|\.spec\.|_test\.py$/i.test(p));
  addCheck(
    "hygiene",
    "tests-present",
    "Automated test files present",
    hasTests ? 8 : 0,
    8,
    hasTests ? "pass" : "fail",
    hasTests ? "Test suite files detected" : "No test files found",
    hasTests ? null : "Add unit/integration tests before public release."
  );

  const hasEnvCommitted = paths.some((p) => /(^|\/)\.env(\.local|\.prod)?$/i.test(p));
  let secretLeak = null;
  for (const [fPath, content] of Object.entries(files)) {
    for (const pat of SECRET_PATTERNS) {
      if (pat.test(content)) {
        secretLeak = fPath;
        break;
      }
    }
    if (secretLeak) break;
  }
  const hygieneClean = !hasEnvCommitted && !secretLeak;
  addCheck(
    "hygiene",
    "secret-hygiene",
    "No committed .env or hardcoded secrets",
    hygieneClean ? 7 : 0,
    7,
    hygieneClean ? "pass" : "fail",
    hygieneClean ? "No .env or secret patterns detected" : `Potential leak: ${secretLeak || ".env file committed"}`,
    hygieneClean ? null : "Remove committed secrets/.env immediately and rotate exposed credentials."
  );

  const score = checks.reduce((acc, c) => acc + c.points, 0);
  const maxScore = checks.reduce((acc, c) => acc + c.maxPoints, 0);
  const grade = gradeFromScore(score);

  const recommendations = checks
    .filter((c) => c.fix)
    .map((c) => ({ id: c.id, category: c.category, status: c.status, fix: c.fix }));

  return {
    repo,
    ecosystem,
    score,
    maxScore,
    grade,
    readyToShip: score >= 80 && hygieneClean,
    summary: {
      passed: checks.filter((c) => c.status === "pass").length,
      warnings: checks.filter((c) => c.status === "warn").length,
      failed: checks.filter((c) => c.status === "fail").length,
    },
    checks,
    recommendations,
    generatedAt: new Date().toISOString(),
  };
}
