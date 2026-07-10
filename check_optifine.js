/**
 * OptiFine Download Page Watcher
 * 新しいOptiFineバージョンを検出してDiscordに通知する
 */

import { parse } from "node-html-parser";
import { readFileSync, writeFileSync, existsSync } from "fs";

// ─── 設定 ────────────────────────────────────────────────────
const OPTIFINE_URL = "https://optifine.net/downloads";
const VERSION_FILE = "last_known.json";

const DISCORD_TOKEN = process.env.DISCORD_BOT_TOKEN ?? "";
const CHANNEL_ID    = process.env.DISCORD_CHANNEL_ID ?? "";

const FETCH_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
    "AppleWebKit/537.36 (KHTML, like Gecko) " +
    "Chrome/125.0.0.0 Safari/537.36",
};
// ─────────────────────────────────────────────────────────────

/**
 * OptiFineのダウンロードページをスクレイピングしてバージョン一覧を返す。
 * @returns {{ [mcVersion: string]: string[] }}
 *   例: { "1.21.4": ["HD_U_J2", "HD_U_J1"], "1.20.6": ["HD_U_I6"] }
 */
async function fetchOptiFineVersions() {
  const resp = await fetch(OPTIFINE_URL, { headers: FETCH_HEADERS });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const html = await resp.text();

  const versions = {};

  // ── アプローチ1: downloadLine クラスの <tr> をパース ──
  const root = parse(html);
  const rows = root.querySelectorAll("tr.downloadLine");

  if (rows.length > 0) {
    for (const row of rows) {
      for (const a of row.querySelectorAll("a[href]")) {
        const parsed = parseOptiFineHref(a.getAttribute("href") ?? "");
        if (parsed) {
          const { mcVer, ofVer } = parsed;
          if (!versions[mcVer]) versions[mcVer] = [];
          if (!versions[mcVer].includes(ofVer)) versions[mcVer].push(ofVer);
        }
      }
    }
    if (Object.keys(versions).length > 0) return versions;
  }

  // ── アプローチ2: 全 <a> リンクをパース（フォールバック） ──
  for (const a of root.querySelectorAll("a[href]")) {
    const parsed = parseOptiFineHref(a.getAttribute("href") ?? "");
    if (parsed) {
      const { mcVer, ofVer } = parsed;
      if (!versions[mcVer]) versions[mcVer] = [];
      if (!versions[mcVer].includes(ofVer)) versions[mcVer].push(ofVer);
    }
  }
  if (Object.keys(versions).length > 0) return versions;

  // ── アプローチ3: ページテキスト全体に regex を適用（最終フォールバック） ──
  const re = /OptiFine[_\s]+([\d]+\.[\d]+\.?[\d]*)[_\s]+HD[_\s]+U[_\s]+(\w+)/gi;
  for (const [, mcVer, ofSuffix] of html.matchAll(re)) {
    const ofVer = `HD_U_${ofSuffix}`;
    if (!versions[mcVer]) versions[mcVer] = [];
    if (!versions[mcVer].includes(ofVer)) versions[mcVer].push(ofVer);
  }

  return versions;
}

/**
 * href / ファイル名から { mcVer, ofVer } を抽出する。
 * 例: "adloadx?f=OptiFine_1.21.4_HD_U_J2.jar" → { mcVer: "1.21.4", ofVer: "HD_U_J2" }
 * @param {string} href
 * @returns {{ mcVer: string, ofVer: string } | null}
 */
function parseOptiFineHref(href) {
  const m = href.match(
    /OptiFine[_\-]([\d]+\.[\d]+\.?[\d]*)[_\-](HD[_\-]U[_\-]\w+?)(?:\.jar|&|$)/i
  );
  if (!m) return null;
  return {
    mcVer: m[1],
    ofVer: m[2].replace(/-/g, "_"),
  };
}

/**
 * 保存済みのバージョン情報を読み込む。
 * @returns {{ [mcVersion: string]: string[] }}
 */
function loadLastKnown() {
  if (!existsSync(VERSION_FILE)) return {};
  return JSON.parse(readFileSync(VERSION_FILE, "utf-8"));
}

/**
 * バージョン情報を JSON ファイルに保存する。
 * @param {{ [mcVersion: string]: string[] }} versions
 */
function saveLastKnown(versions) {
  writeFileSync(VERSION_FILE, JSON.stringify(versions, null, 2), "utf-8");
  console.log(`[保存] ${VERSION_FILE} を更新しました`);
}

/**
 * 新旧を比較して新規エントリを返す。
 * @param {{ [mcVersion: string]: string[] }} oldData
 * @param {{ [mcVersion: string]: string[] }} newData
 * @returns {Array<{ mcVer: string, ofVer: string }>}
 */
function findNewVersions(oldData, newData) {
  const results = [];
  for (const [mcVer, ofList] of Object.entries(newData)) {
    for (const ofVer of ofList) {
      if (!(oldData[mcVer] ?? []).includes(ofVer)) {
        results.push({ mcVer, ofVer });
      }
    }
  }
  return results;
}

/**
 * Discord Bot API を使ってチャンネルに通知を送る。
 * @param {Array<{ mcVer: string, ofVer: string }>} newEntries
 */
async function sendDiscordNotification(newEntries) {
  if (!DISCORD_TOKEN || !CHANNEL_ID) {
    console.error("[エラー] DISCORD_BOT_TOKEN または DISCORD_CHANNEL_ID が未設定です");
    process.exit(1);
  }

  const lines = ["## 🎮 OptiFine 新バージョン検出！"];
  for (const { mcVer, ofVer } of newEntries.sort((a, b) => b.mcVer.localeCompare(a.mcVer))) {
    lines.push(`- **Minecraft ${mcVer}** → \`${ofVer}\``);
    lines.push(`  📥 ${OPTIFINE_URL}`);
  }
  const now = new Date().toISOString().replace("T", " ").slice(0, 16) + " UTC";
  lines.push(`\n🕐 検出時刻: ${now}`);

  const resp = await fetch(
    `https://discord.com/api/v10/channels/${CHANNEL_ID}/messages`,
    {
      method: "POST",
      headers: {
        Authorization: `Bot ${DISCORD_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ content: lines.join("\n") }),
    }
  );

  if (resp.ok) {
    console.log(`[通知] Discord に送信しました (${newEntries.length} 件)`);
  } else {
    const text = await resp.text();
    console.error(`[エラー] Discord API エラー: ${resp.status} ${text}`);
    process.exit(1);
  }
}

// ─── メイン ──────────────────────────────────────────────────
async function main() {
  console.log(`[開始] OptiFine チェック: ${new Date().toISOString()}`);

  let current;
  try {
    current = await fetchOptiFineVersions();
  } catch (err) {
    console.error("[エラー] ページ取得失敗:", err.message);
    process.exit(1);
  }

  const totalEntries = Object.values(current).reduce((s, arr) => s + arr.length, 0);
  if (totalEntries === 0) {
    console.warn("[警告] バージョン情報を取得できませんでした（ページ構造が変わった可能性）");
    process.exit(1);
  }
  console.log(`[取得] ${totalEntries} 件のエントリを確認`);

  const lastKnown = loadLastKnown();

  if (Object.keys(lastKnown).length === 0) {
    console.log("[初回] バージョン情報を保存しました（通知はスキップ）");
    saveLastKnown(current);
    return;
  }

  const newEntries = findNewVersions(lastKnown, current);

  if (newEntries.length > 0) {
    console.log(`[検出] 新バージョン ${newEntries.length} 件:`, newEntries);
    await sendDiscordNotification(newEntries);
    saveLastKnown(current);
  } else {
    console.log("[結果] 新バージョンなし");
  }
}

main();