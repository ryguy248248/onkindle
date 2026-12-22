import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Script } from "node:vm";

const read = (path) => readFile(new URL("../" + path, import.meta.url), "utf8");

test("chat layout has non-grid fallbacks and narrow/short viewport rules", async () => {
  const css = await read("public/style.css");
  assert.match(css, /\.chat-page\s*\{[\s\S]*?display:\s*flex/);
  assert.match(css, /@media\s*\(max-width:\s*640px\)/);
  assert.match(css, /@media\s*\(max-width:\s*380px\)/);
  assert.match(css, /@media\s*\(max-height:\s*650px\)/);
  assert.match(css, /\.chat-page \.chat-scroll[\s\S]*?overflow-y:\s*auto/);
});

test("life simulator keeps a block-layout fallback when CSS Grid is unavailable", async () => {
  const html = await read("public/eink-life.html");
  const script = await read("public/eink-life.js");
  assert.match(html, /\.stats-grid\s*\{\s*display:\s*block/);
  assert.match(html, /\.controls\s*\{\s*display:\s*block/);
  assert.match(html, /@supports\s*\(display:\s*grid\)/);
  assert.match(html, /id="choice-box"/);
  assert.match(script, /function triggerDilemma/);
  assert.match(script, /btn\.onclick\s*=/);
});

test("chat script includes fallbacks for older DOM implementations", async () => {
  const script = await read("public/chat.js");
  assert.match(script, /function findByClass/);
  assert.match(script, /function readText/);
  assert.match(script, /function writeText/);
  assert.doesNotMatch(script, /\.querySelector\s*\(/);
  assert.match(script, /XMLHttpRequest/);
});

test("profile editor supports keyboard and touch interaction", async () => {
  const script = await read("public/profile.js");
  assert.match(script, /onkeydown\s*=/);
  assert.match(script, /ontouchstart\s*=/);
  assert.match(script, /ontouchmove\s*=/);
  assert.match(script, /ontouchend\s*=/);
  assert.match(script, /onmousedown\s*=/);
});

test("browser scripts parse as JavaScript", async () => {
  for (const path of ["public/chat.js", "public/profile.js", "public/eink-life.js"]) {
    const source = await read(path);
    assert.doesNotThrow(() => new Script(source, { filename: path }), path + " should parse");
  }
});

test("life simulator formats currency with thousands separators", async () => {
  const script = await read("public/eink-life.js");
  const start = script.indexOf("function formatMoney(value) {");
  const end = script.indexOf("\n}", start) + 2;
  assert.ok(start >= 0 && end > 1, "formatMoney should exist");
  const formatMoney = new Function(script.slice(start, end) + "\nreturn formatMoney;")();
  assert.equal(formatMoney(1234567), "1,234,567");
  assert.equal(formatMoney(42), "42");
});


test("community suggestions have a chat navigation link and voting routes", async () => {
  const worker = await read("src/worker.ts");
  const css = await read("public/style.css");
  const migration = await read("migrations/0005_suggestions.sql");
  assert.ok(worker.includes('href="/suggestions"'));
  assert.ok(worker.includes('if (path === "/suggestions")'));
  assert.match(worker, /INSERT INTO suggestion_votes/);
  assert.match(worker, /DELETE FROM suggestion_votes/);
  assert.match(worker, /Only the owner can update suggestion statuses/);
  assert.match(css, /\.suggestion-list/);
  assert.match(css, /@media \(max-width: 480px\)/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS suggestions/);
  assert.match(migration, /PRIMARY KEY \(suggestion_id, user_id\)/);
});

test("expanded life simulator and Tic Tac Toe keep e-ink-friendly controls", async () => {
  const lifeHtml = await read("public/eink-life.html");
  const lifeScript = await read("public/eink-life.js");
  const ticHtml = await read("public/tic-tac-toe.html");
  assert.match(lifeHtml, /id="btn-pet"/);
  assert.match(lifeHtml, /id="btn-mission"/);
  assert.match(lifeScript, /function doActivity/);
  assert.match(lifeScript, /eink_life_daily_mission/);
  assert.match(ticHtml, /id="mode-ai"/);
  assert.match(ticHtml, /id="mode-two"/);
  assert.match(ticHtml, /id="difficulty"/);
  assert.match(ticHtml, /id="size"/);
  assert.match(ticHtml, /@supports \(display:grid\)/);
  const gameScript = ticHtml.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(gameScript, "Tic Tac Toe script should exist");
  assert.doesNotThrow(() => new Script(gameScript[1]), "Tic Tac Toe script should parse");
});

test("Cookie Clicker includes additional buildings and milestone tracking", async () => {
  const worker = await read("src/worker.ts");
  assert.match(worker, /buy-bakery/);
  assert.match(worker, /buy-farm/);
  assert.match(worker, /buy-factory/);
  assert.match(worker, /Cookie Milestones/);
  assert.match(worker, /action === "golden"/);
});


test("DM social upgrades include authorized reactions, typing, and pinned conversations", async () => {
  const worker = await read("src/worker.ts");
  const migration = await read("migrations/0007_social_extras.sql");
  const css = await read("public/style.css");
  assert.match(worker, /action === "typing" \|\| action === "react-dm"/);
  assert.match(worker, /SELECT id FROM direct_messages WHERE id = \?/);
  assert.match(worker, /data-emoji/);
  assert.match(worker, /id="dm-typing"/);
  assert.match(worker, /action === "pin-chat" \|\| action === "unpin-chat"/);
  assert.match(worker, /dm_pins/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS dm_reactions/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS dm_typing/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS dm_pins/);
  assert.match(css, /\.dm-react/);
  assert.match(css, /\.dm-typing/);
});

test("profile customization and notification preferences are persisted and applied", async () => {
  const worker = await read("src/worker.ts");
  const migration = await read("migrations/0007_social_extras.sql");
  const css = await read("public/style.css");
  assert.match(worker, /profile_accent/);
  assert.match(worker, /profile_banner/);
  assert.match(worker, /action === "save-notifications"/);
  assert.match(worker, /Hidden by your preferences/);
  assert.match(worker, /enabled\.dms/);
  assert.match(worker, /enabled\.neighborhood/);
  assert.match(worker, /enabled\.guestbook/);
  assert.match(worker, /enabled\.updates/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS notification_preferences/);
  assert.match(migration, /ALTER TABLE user_profiles ADD COLUMN profile_accent/);
  assert.match(migration, /ALTER TABLE user_profiles ADD COLUMN profile_banner/);
  assert.match(css, /\.profile-accent-ocean/);
  assert.match(css, /\.profile-banner/);
});
