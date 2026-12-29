// Test the exact tarball npm would publish, offline and outside the repository.
// Never let a test install into the developer's real agent configuration.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const home = mkdtempSync(join(tmpdir(), "takoapi-installer-"));
try {
  const npm = process.env.npm_execpath;
  const [pkg] = JSON.parse(execFileSync(process.execPath, [
    npm, "pack", "./packages/takoapi-install", "--ignore-scripts", "--json", "--pack-destination", home,
  ], { encoding: "utf8" }));
  assert.deepEqual(pkg.files.map(file => file.path).sort(), [
    "README.md", "assets/opencode-agent.md", "assets/opencode-command.md", "assets/skill.md",
    "bin/cli.js", "package.json",
  ]);

  const tarball = pathToFileURL(join(home, pkg.filename));
  const options = {
    cwd: home,
    encoding: "utf8",
    timeout: 30000,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      CODEX_HOME: join(home, ".codex"),
      npm_config_cache: join(home, ".npm"),
      npm_config_update_notifier: "false",
    },
  };
  const installers = [
    [process.execPath, npm, "exec", "--offline", "--yes", `--package=${tarball}`, "--", "takoapi-install"],
  ];
  if (process.platform !== "win32") installers.push(["sh", resolve("public/install.sh")]);
  const files = {
    ".claude/skills/takoapi/SKILL.md": "skill.md",
    ".codex/skills/takoapi/SKILL.md": "skill.md",
    ".agents/skills/takoapi/SKILL.md": "skill.md",
    ".config/opencode/agent/takoapi.md": "opencode-agent.md",
    ".config/opencode/command/takoapi.md": "opencode-command.md",
  };
  for (const [command, ...prefix] of installers) {
    const run = (...args) => execFileSync(command, [...prefix, ...args], options);
    assert.match(run("--help"), /--uninstall/);
    assert.ok(run("--mcp").includes("https://takoapi.com/mcp"));
    for (const target of Object.keys(files)) assert.equal(existsSync(join(home, target)), false);
    run("--all");
    for (const target of Object.keys(files)) writeFileSync(join(home, dirname(target), "keep.txt"), "mine");
    run("--all");
    for (const [target, asset] of Object.entries(files)) {
      assert.deepEqual(readFileSync(join(home, target)), readFileSync(join("packages/takoapi-install/assets", asset)));
    }
    run("--all", "--uninstall");
    for (const target of Object.keys(files)) {
      assert.equal(existsSync(join(home, target)), false);
      assert.equal(readFileSync(join(home, dirname(target), "keep.txt"), "utf8"), "mine");
    }
    console.log(`${command === "sh" ? "install.sh" : pkg.id} passed: help, MCP, repeat install, all five files, safe uninstall.`);
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
