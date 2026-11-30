import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

type RunBuild = (script: string, env?: Record<string, string>) => SpawnSyncReturns<string>;

function isolatedBuild(check: (run: RunBuild, pin: string) => void) {
  const root = mkdtempSync(path.join(tmpdir(), "texttext-build-contract-"));
  const scripts = path.join(root, "mac", "scripts");
  const bin = path.join(root, "bin");
  const pin = path.join(root, "mac", "Package.resolved");
  function run(script: string, env: Record<string, string> = {}) {
    return spawnSync("bash", [path.join(scripts, script)], {
      encoding: "utf8",
      env: { PATH: `${bin}:${process.env.PATH}`, TMPDIR: root, TEXTTEXT_FIXTURE_PIN: pin, ...env },
    });
  }
  try {
    mkdirSync(scripts, { recursive: true });
    mkdirSync(bin);
    for (const name of ["build-app.sh", "build-store.sh"]) {
      const target = path.join(scripts, name);
      copyFileSync(path.join("mac", "scripts", name), target);
      chmodSync(target, 0o755);
    }
    writeFileSync(pin, "original standalone package resolution\n");
    writeFileSync(path.join(bin, "security"), `#!/bin/sh
printf '%s\n' '1) "Apple Distribution: Fixture (DIST012345)"' '2) "Apple Development: Fixture (DEVE012345)"'
`, { mode: 0o755 });
    writeFileSync(path.join(bin, "node"), "#!/bin/sh\necho UNEXPECTED_NODE_GATE >&2\nexit 74\n", { mode: 0o755 });
    writeFileSync(path.join(bin, "swift"), `#!/bin/sh
printf 'BUILD_BOUNDARY %s %s %s %s\n' "$TEXTTEXT_STORE" "$TEXTTEXT_STORE_PROFILE_SUFFIX" "$TEXTTEXT_SIGN_ID" "$TEXTTEXT_APP_GROUP"
printf 'temporary Store resolution\n' > "$TEXTTEXT_FIXTURE_PIN"
exit 77
`, { mode: 0o755 });
    check(run, pin);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it("refuses a standalone build with missing release metadata before invoking Swift", () => {
  isolatedBuild(run => {
    const complete = { TEXTTEXT_BUNDLE_ID: "test.texttext", TEXTTEXT_PRODUCT_ORIGIN: "https://texttext.test", TEXTTEXT_SPARKLE_PUBLIC_KEY: "fixture" };
    for (const key of Object.keys(complete)) {
      const result = run("build-app.sh", { ...complete, [key]: "" });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain(`${key} must be set`);
      expect(result.stdout).not.toContain("BUILD_BOUNDARY");
    }
  });
});

it.each([
  { local: "0", profile: "AppStore", identity: "Apple Distribution: Fixture (DIST012345)", team: "DIST012345" },
  { local: "1", profile: "Dev", identity: "Apple Development: Fixture (DEVE012345)", team: "DEVE012345" },
])("selects the $profile Store lane and restores the standalone lockfile after failure", ({ local, profile, identity, team }) => {
  isolatedBuild((run, pin) => {
    const result = run("build-store.sh", { TEXTTEXT_STORE_LOCAL: local });
    expect(result.status).toBe(77);
    expect(result.stdout).toContain(`BUILD_BOUNDARY 1 ${profile} ${identity} ${team}.group.app.texttext`);
    expect(result.stderr).not.toContain("UNEXPECTED_NODE_GATE");
    expect(readFileSync(pin, "utf8")).toBe("original standalone package resolution\n");
  });
});
