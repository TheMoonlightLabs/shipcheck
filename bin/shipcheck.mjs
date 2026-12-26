#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { auditRepoSnapshot, collectLocalRepo } from "../src/auditor.mjs";
import { generateLaunchKit } from "../src/generator.mjs";
import { fetchGitHubRepoSnapshot } from "../src/github.mjs";

const VERSION = "0.1.0";

function printHelp() {
  console.log(`shipcheck v${VERSION} — Open-internet release-readiness auditor & launch-kit generator

Usage:
  shipcheck audit [dir] [--json] [--min-score N]
  shipcheck audit-gh <owner/repo> [--json] [--min-score N]
  shipcheck init [--ecosystem node|python] [--name pkg] [--out dir] [--dry-run]
  shipcheck --version | --help

Exit codes:
  0  Audit passed (score >= min-score) or init succeeded
  1  Audit below min-score or runtime error
  2  Invalid CLI usage`);
}

function formatReport(report) {
  const lines = [
    `ShipCheck Report: ${report.repo} (${report.ecosystem})`,
    `Score: ${report.score}/${report.maxScore}  Grade: ${report.grade}  Ready: ${report.readyToShip ? "YES" : "NO"}`,
    `Summary: ${report.summary.passed} passed, ${report.summary.warnings} warnings, ${report.summary.failed} failed`,
    "",
  ];
  for (const c of report.checks) {
    const tag = c.status === "pass" ? "[PASS]" : c.status === "warn" ? "[WARN]" : "[FAIL]";
    lines.push(`${tag} (${c.points}/${c.maxPoints}) ${c.title} — ${c.detail}`);
    if (c.fix) lines.push(`       Fix: ${c.fix}`);
  }
  return lines.join("\n");
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json" || arg === "--dry-run" || arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v") {
      flags[arg.replace(/^-+/, "")] = true;
    } else if (arg.startsWith("--") && i + 1 < args.length) {
      flags[arg.slice(2)] = args[++i];
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

async function main() {
  const { positional, flags } = parseFlags(process.argv.slice(2));

  if (flags.version || flags.v) {
    console.log(VERSION);
    return;
  }
  if (flags.help || flags.h || positional.length === 0) {
    printHelp();
    return;
  }

  const cmd = positional[0];
  const minScore = flags["min-score"] ? Number(flags["min-score"]) : 0;

  if (cmd === "audit") {
    const dir = positional[1] || ".";
    const snapshot = collectLocalRepo(dir);
    const report = auditRepoSnapshot(snapshot);
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatReport(report));
    }
    if (report.score < minScore) process.exit(1);
    return;
  }

  if (cmd === "audit-gh") {
    const slug = positional[1];
    if (!slug) {
      console.error("Error: missing <owner/repo> argument.");
      process.exit(2);
    }
    const snapshot = await fetchGitHubRepoSnapshot(slug, { token: process.env.GITHUB_TOKEN });
    const report = auditRepoSnapshot(snapshot);
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatReport(report));
    }
    if (report.score < minScore) process.exit(1);
    return;
  }

  if (cmd === "init") {
    const ecosystem = flags.ecosystem || "node";
    const outDir = path.resolve(flags.out || ".");
    const name = flags.name || path.basename(outDir);
    const kit = generateLaunchKit(ecosystem, { name });

    if (flags["dry-run"]) {
      console.log(JSON.stringify({ outDir, ecosystem: kit.ecosystem, files: Object.keys(kit.files) }, null, 2));
      return;
    }

    for (const [relPath, content] of Object.entries(kit.files)) {
      const dest = path.join(outDir, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, content, "utf8");
      console.log(`wrote ${relPath}`);
    }
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}

main().catch((err) => {
  console.error(`shipcheck error: ${err.message}`);
  process.exit(1);
});
