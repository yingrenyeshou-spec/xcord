import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadTs } from "./helpers/loadTs.mjs";

const lib = loadTs("src/lib/siteRedirect.ts");

test("https URLのみ保存できる", () => {
  assert.equal(lib.validateSiteRedirectInput({ mode: "link", targetUrl: "https://socialhub-web-l9g8.onrender.com/" }).ok, true);
  assert.equal(lib.validateSiteRedirectInput({ mode: "link", targetUrl: "http://example.com/" }).ok, false);
  assert.equal(lib.validateSiteRedirectInput({ mode: "redirect", targetUrl: "javascript:alert(1)" }).ok, false);
  assert.equal(lib.validateSiteRedirectInput({ mode: "link", targetUrl: "not a url" }).ok, false);
  assert.equal(lib.validateSiteRedirectInput({ mode: "link", targetUrl: "" }).ok, false);
  assert.equal(lib.validateSiteRedirectInput({ mode: "off", targetUrl: "" }).ok, true);
  assert.equal(lib.validateSiteRedirectInput({ mode: "bogus", targetUrl: "https://example.com/" }).ok, false);
});

test("秒数は0〜30に丸める", () => {
  assert.equal(lib.validateSiteRedirectInput({ mode: "redirect", targetUrl: "https://example.com/", delaySeconds: 99 }).value.delaySeconds, 30);
  assert.equal(lib.validateSiteRedirectInput({ mode: "redirect", targetUrl: "https://example.com/", delaySeconds: -5 }).value.delaySeconds, 0);
  assert.equal(lib.validateSiteRedirectInput({ mode: "redirect", targetUrl: "https://example.com/" }).value.delaySeconds, 3);
});

test("移動先ホストと同じサイトでは出さない（往復ループ防止）", () => {
  const setting = { mode: "redirect", targetUrl: "https://socialhub-web-l9g8.onrender.com/" };
  assert.equal(lib.shouldShowSiteRedirect(setting, "xcord-xxf0.onrender.com", "/home"), true);
  assert.equal(lib.shouldShowSiteRedirect(setting, "socialhub-web-l9g8.onrender.com", "/home"), false);
  assert.equal(lib.shouldShowSiteRedirect(setting, "SOCIALHUB-WEB-L9G8.onrender.com:443", "/home"), false);
  const link = { mode: "link", targetUrl: "https://xcord-xxf0.onrender.com/" };
  assert.equal(lib.shouldShowSiteRedirect(link, "xcord-xxf0.onrender.com", "/"), false);
  assert.equal(lib.shouldShowSiteRedirect(link, "socialhub-web-l9g8.onrender.com", "/"), true);
});

test("オフと管理画面では出さない", () => {
  const setting = { mode: "redirect", targetUrl: "https://socialhub-web-l9g8.onrender.com/" };
  assert.equal(lib.shouldShowSiteRedirect({ ...setting, mode: "off" }, "xcord-xxf0.onrender.com", "/home"), false);
  assert.equal(lib.shouldShowSiteRedirect(setting, "xcord-xxf0.onrender.com", "/admin"), false);
  assert.equal(lib.shouldShowSiteRedirect(setting, "xcord-xxf0.onrender.com", "/admin/users"), false);
});

test("変更APIは管理者権限チェックを通る", () => {
  const src = readFileSync("src/app/api/site-redirect/route.ts", "utf8");
  assert.match(src, /requireAdminSession/);
  assert.match(src, /status: 403/);
});
