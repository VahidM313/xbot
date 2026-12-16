import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

describe("xbot naming and unified master/slave layout", () => {
  test("manifests configure both Cloudflare worker and Vercel app as xbot from repo root", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8"));
    const wrangler = readFileSync("wrangler.toml", "utf8");
    expect(pkg.name).toBe("xbot");
    expect(pkg.scripts["slave:deploy"]).toBe("bun scripts/deploy-slave.js");
    expect(pkg.scripts["commands:set"]).toBeDefined();
    expect(pkg.dependencies?.["@napi-rs/canvas"]).toBeDefined();
    expect(wrangler).toMatch(/^name\s*=\s*"xbot"/m);
    expect(wrangler).toMatch(/^main\s*=\s*"src\/master\/worker\.js"/m);

    expect(existsSync("vercel.json")).toBe(true);
    const vercel = JSON.parse(readFileSync("vercel.json", "utf8"));
    expect(vercel.functions["api/card.js"].includeFiles).toBe("assets/fonts/**");
    expect(vercel.functions["api/work.js"].maxDuration).toBe(60);

    expect(existsSync("api/card.js")).toBe(true);
    expect(existsSync("api/work.js")).toBe(true);
    expect(existsSync("src/slave/draw.js")).toBe(true);
    expect(existsSync("assets/fonts/Inter-Regular.ttf")).toBe(true);
    expect(existsSync("render")).toBe(false);
  });
});
