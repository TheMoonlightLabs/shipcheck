import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { auditRepoSnapshot } from "../src/auditor.mjs";
import { generateLaunchKit } from "../src/generator.mjs";
import worker from "../worker/index.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("auditRepoSnapshot scores a complete Node.js repo as A / readyToShip", () => {
  const report = auditRepoSnapshot({
    repo: "TheMoonlightLabs/example",
    paths: [
      "package.json",
      ".github/workflows/ci.yml",
      ".github/workflows/release.yml",
      "Dockerfile",
      ".dockerignore",
      "README.md",
      "LICENSE",
      "test/app.test.mjs",
    ],
    files: {
      "package.json": JSON.stringify({
        name: "@themoonlightlabs/example",
        version: "1.0.0",
        bin: { example: "./bin/example.mjs" },
        files: ["bin/", "src/"],
        license: "MIT",
        repository: "https://github.com/TheMoonlightLabs/example",
        engines: { node: ">=20" },
      }),
      ".github/workflows/ci.yml": "jobs:\n  test:\n    steps:\n      - run: npm test",
      ".github/workflows/release.yml": "permissions:\n  id-token: write\nsteps:\n  - run: npm publish --provenance",
      Dockerfile: "FROM node:22-alpine\nUSER app\nHEALTHCHECK CMD node -e 0",
      "README.md": "# Example\n## Install\n`npm i -g example`\n## Usage\n`example --help`",
    },
  });

  assert.equal(report.ecosystem, "node");
  assert.equal(report.score, 100);
  assert.equal(report.grade, "A");
  assert.equal(report.readyToShip, true);
});

test("auditRepoSnapshot flags secret leaks and missing rails", () => {
  const report = auditRepoSnapshot({
    repo: "leaky/repo",
    paths: ["package.json", ".env"],
    files: {
      "package.json": JSON.stringify({ name: "leaky" }),
      "README.md": "token = " + ["ghp", "1234567890123456789012345"].join("_"),
    },
  });

  assert.equal(report.readyToShip, false);
  assert.ok(report.score < 50);
  const sec = report.checks.find((c) => c.id === "secret-hygiene");
  assert.equal(sec.status, "fail");
});

test("generateLaunchKit creates OIDC release workflow & hardened Dockerfile for Python", () => {
  const kit = generateLaunchKit("python", { name: "mycli" });
  assert.equal(kit.ecosystem, "python");
  assert.match(kit.files[".github/workflows/release.yml"], /id-token:\s*write/);
  assert.match(kit.files[".github/workflows/release.yml"], /pypa\/gh-action-pypi-publish/);
  assert.match(kit.files["Dockerfile"], /USER app/);
  assert.match(kit.files["Dockerfile"], /HEALTHCHECK/);
});

test("Cloudflare Worker handles /health, /kit, and POST /audit", async () => {
  const healthRes = await worker.fetch(new Request("https://shipcheck.example/health"));
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);

  const kitRes = await worker.fetch(new Request("https://shipcheck.example/kit?ecosystem=node&name=demo"));
  assert.equal(kitRes.status, 200);
  const kit = await kitRes.json();
  assert.ok(kit.files[".github/workflows/ci.yml"]);

  const auditRes = await worker.fetch(
    new Request("https://shipcheck.example/audit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        repo: "demo/pkg",
        paths: ["package.json", "LICENSE"],
        files: { "package.json": JSON.stringify({ name: "demo", version: "0.1.0", bin: { demo: "./bin.js" } }) },
      }),
    })
  );
  assert.equal(auditRes.status, 200);
  const audit = await auditRes.json();
  assert.equal(audit.repo, "demo/pkg");
  assert.equal(audit.ecosystem, "node");
});

test("CLI runs shipcheck audit --json on itself", () => {
  const out = execFileSync("node", [path.join(ROOT, "bin/shipcheck.mjs"), "audit", ROOT, "--json"], {
    encoding: "utf8",
  });
  const report = JSON.parse(out);
  assert.equal(report.ecosystem, "node");
  assert.ok(report.score >= 40);
});
