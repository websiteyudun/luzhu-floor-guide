/**
 * 桃園市蘆竹地政事務所 — 多語導覽語音 MP3 自動化增量生成腳本
 * 支援聲道：
 *   - mandarin：國語聲道（竹竹・台灣自然女聲 zh-TW-HsiaoChenNeural，存於 assets/audio/zhuzhu/）
 *   - taigi：台語聲道（呼叫 taigi-teaching-agent / 意傳媠聲，並以 FFmpeg 轉為 MP3 存於 assets/audio/taigi/）
 *   - hakka：客語聲道（預留 API 擴充介面，日後填入客語 TTS API 即可一鍵批次產出）
 *
 * 使用範例：
 *   node scripts/generate-audio.js                     # 增量更新所有已啟用聲道（mandarin + taigi）
 *   node scripts/generate-audio.js --channel=mandarin  # 僅更新國語聲道
 *   node scripts/generate-audio.js --channel=taigi     # 僅更新台語聲道
 *   node scripts/generate-audio.js --channel=taigi --limit=4  # 僅先產出前 4 段台語測試
 *   node scripts/generate-audio.js --force             # 強制重新產出所有音檔
 */

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");

const ROOT = path.resolve(__dirname, "..");
const DATA_PATH = path.join(ROOT, "js", "data.js");
const MANIFEST_PATH = path.join(ROOT, "js", "audio-manifest.js");

// taigi-teaching-agent 本地安裝路徑（可透過環境變數 TAIGI_AGENT_DIR 覆寫）
const TAIGI_AGENT_DIR =
  process.env.TAIGI_AGENT_DIR ||
  path.resolve(ROOT, "..", "taigi-teaching-agent");
const TAIGI_PYTHON = path.join(TAIGI_AGENT_DIR, ".venv", "Scripts", "python.exe");
const TAIGI_FFMPEG = path.join(TAIGI_AGENT_DIR, ".venv", "Scripts", "ffmpeg.exe");

const FORCE_ALL = process.argv.includes("--force");
const CHANNEL_ARG = (process.argv.find((a) => a.startsWith("--channel=")) || "").split("=")[1] || "all";
const LIMIT_ARG = parseInt((process.argv.find((a) => a.startsWith("--limit=")) || "").split("=")[1] || "0", 10);
const KEYS_ARG = (process.argv.find((a) => a.startsWith("--keys=")) || "").split("=")[1] || "";
const TARGET_KEYS = KEYS_ARG ? new Set(KEYS_ARG.split(",").map((s) => s.trim()).filter(Boolean)) : null;

function hashText(text) {
  const normalized = String(text || "").trim().replace(/\s+/g, " ");
  let h = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    h ^= normalized.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function loadGuideData() {
  global.window = {};
  delete require.cache[require.resolve(DATA_PATH)];
  require(DATA_PATH);
  return global.window.GUIDE_DATA;
}

function loadExistingManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) return {};
  try {
    global.window = {};
    delete require.cache[require.resolve(MANIFEST_PATH)];
    require(MANIFEST_PATH);
    return global.window.AUDIO_MANIFEST || {};
  } catch (_) {
    return {};
  }
}

function writeManifest(manifestObj) {
  manifestObj.generatedAt = new Date().toISOString();
  const manifestJs = `/**
 * 自動生成的多語導覽語音 MP3 清單與文字指紋檔（請勿手動修改）
 * 由 scripts/generate-audio.js 自動維護
 */
window.AUDIO_MANIFEST = ${JSON.stringify(manifestObj, null, 2)};
`;
  fs.writeFileSync(MANIFEST_PATH, manifestJs, "utf8");
}

function collectChannelScripts(data, channelId) {
  const ch = data.channels[channelId];
  if (!ch) return [];

  const tasks = [];
  const pushIfText = (key, text) => {
    const t = String(text || "").trim();
    if (t) tasks.push({ channelId, key, text: t });
  };

  pushIfText("welcome", ch.greeting);
  const summary = data.agency.welcomeSummary[channelId] || "";
  if (ch.greeting && summary) {
    pushIfText("overview-overview", `${ch.greeting} ${summary}`);
  }

  ["1f", "2f", "3f"].forEach((floorId) => {
    const floor = data.floors[floorId];
    pushIfText(`overview-${floorId}`, floor.overviewScript[channelId]);
    floor.spots.forEach((spot) => {
      pushIfText(spot.id, spot.script[channelId]);
    });
  });

  return tasks;
}

// =========================================================================
// 聲道 1：國語（Microsoft Edge Neural TTS — 曉臻 zh-TW-HsiaoChenNeural）
// =========================================================================
async function synthesizeMandarin(text, outPath) {
  const tts = new MsEdgeTTS();
  await tts.setMetadata("zh-TW-HsiaoChenNeural", OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);

  const dir = path.dirname(outPath);
  const tmpDir = path.join(dir, `.tmp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    const { audioFilePath } = await tts.toFile(tmpDir, text);
    fs.renameSync(audioFilePath, outPath);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (typeof tts.close === "function") {
      try {
        tts.close();
      } catch (_) {}
    }
  }
}

// =========================================================================
// 聲道 2：台語（呼叫 taigi-teaching-agent / 意傳媠聲 + 自動分段防 25 秒截斷 + FFmpeg 拼接）
// =========================================================================
function splitTaigiChunks(text, maxChars = 52) {
  const cleaned = String(text || "").trim().replace(/\s+/g, " ");
  if (cleaned.length <= maxChars) return [cleaned];

  // 先依句尾標點拆句，若單句仍過長再依逗號／頓號細分
  const rawSentences = cleaned.match(/[^。！？；!?;]+[。！？；!?;]?/g) || [cleaned];
  const pieces = [];
  for (const s of rawSentences) {
    const trimmed = s.trim();
    if (!trimmed) continue;
    if (trimmed.length <= maxChars) {
      pieces.push(trimmed);
    } else {
      const subParts = trimmed.match(/[^，、,]+[，、,]?/g) || [trimmed];
      let buf = "";
      for (const sp of subParts) {
        if (buf && buf.length + sp.length > maxChars) {
          pieces.push(buf.trim());
          buf = sp;
        } else {
          buf += sp;
        }
      }
      if (buf.trim()) pieces.push(buf.trim());
    }
  }

  // 將相鄰短句合併至不超過 maxChars，減少請求次數同時絕不觸及 25 秒上限
  const chunks = [];
  let current = "";
  for (const p of pieces) {
    if (current && current.length + p.length > maxChars) {
      chunks.push(current);
      current = p;
    } else {
      current += p;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

async function synthesizeTaigi(text, outPath) {
  if (!fs.existsSync(TAIGI_PYTHON)) {
    throw new Error(`找不到 taigi-teaching-agent Python 環境：${TAIGI_PYTHON}`);
  }
  const dir = path.dirname(outPath);
  const workDir = path.join(dir, `.tmp_taigi_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  fs.mkdirSync(workDir, { recursive: true });

  try {
    const env = {
      ...process.env,
      PATH: `${path.dirname(TAIGI_PYTHON)};${process.env.PATH || ""}`,
      PYTHONIOENCODING: "utf-8"
    };

    const chunks = splitTaigiChunks(text, 52);
    const wavPaths = [];

    for (let idx = 0; idx < chunks.length; idx++) {
      const chunkWav = path.join(workDir, `part_${idx}.wav`);
      if (chunks.length > 1) {
        console.log(`  ↳ 台語分段 (${idx + 1}/${chunks.length}, ${chunks[idx].length}字)...`);
      }

      let ok = false;
      let lastErr = null;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          execFileSync(TAIGI_PYTHON, ["-m", "taigi", "tts", chunks[idx], "-o", chunkWav], {
            cwd: TAIGI_AGENT_DIR,
            env,
            stdio: "pipe",
            timeout: 120000
          });
          if (fs.existsSync(chunkWav) && fs.statSync(chunkWav).size >= 500) {
            ok = true;
            break;
          }
          lastErr = new Error(`意傳媠聲分段 ${idx + 1} 產出過小`);
        } catch (err) {
          lastErr = err;
        }
        console.warn(`  [台語重試 ${attempt}/3] 稍候 22 秒後重試...`);
        await new Promise((r) => setTimeout(r, 22000));
      }
      if (!ok) {
        throw lastErr || new Error(`意傳媠聲分段 ${idx + 1} 合成失敗`);
      }
      wavPaths.push(chunkWav);

      // 同一長段落內各分段之間間隔 21 秒遵守意傳限流
      if (idx + 1 < chunks.length) {
        await new Promise((r) => setTimeout(r, 21000));
      }
    }

    if (wavPaths.length === 1) {
      execFileSync(
        TAIGI_FFMPEG,
        ["-y", "-i", wavPaths[0], "-af", "loudnorm=I=-15:TP=-1.5:LRA=11", "-ac", "1", "-ar", "24000", "-b:a", "48k", outPath],
        { stdio: "pipe", timeout: 30000 }
      );
    } else {
      const listFile = path.join(workDir, "concat.txt");
      const listContent = wavPaths
        .map((p) => `file '${p.replace(/\\/g, "/").replace(/'/g, "'\\''")}'`)
        .join("\n");
      fs.writeFileSync(listFile, listContent, "utf8");

      execFileSync(
        TAIGI_FFMPEG,
        ["-y", "-f", "concat", "-safe", "0", "-i", listFile, "-af", "loudnorm=I=-15:TP=-1.5:LRA=11", "-ac", "1", "-ar", "24000", "-b:a", "48k", outPath],
        { stdio: "pipe", timeout: 45000 }
      );
    }
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}

// =========================================================================
// 聲道 3：客語（預留 API 擴充介面）
// 未來取得客語 TTS API（如客委會／工研院／第三方 API）後，於此實作並將
// js/data.js 的 channels.hakka.enabled 設為 true 即可自動啟用。
// =========================================================================
async function synthesizeHakka(_text, _outPath) {
  throw new Error("尚未設定客語 TTS API，請於 scripts/generate-audio.js 的 synthesizeHakka() 填入客語 API。");
}

async function synthesizeByChannel(channelId, text, outPath) {
  if (channelId === "mandarin") return synthesizeMandarin(text, outPath);
  if (channelId === "taigi") return synthesizeTaigi(text, outPath);
  if (channelId === "hakka") return synthesizeHakka(text, outPath);
  throw new Error(`不支援的聲道：${channelId}`);
}

async function main() {
  const data = loadGuideData();
  const prevManifest = loadExistingManifest();

  // 相容舊版 manifest（zhuzhu -> mandarin）
  const prevMandarin = prevManifest.mandarin || prevManifest.zhuzhu || {};
  const nextManifest = {
    generatedAt: new Date().toISOString(),
    voices: {
      mandarin: "zh-TW-HsiaoChenNeural",
      taigi: "ithuan-hapsing (via taigi-teaching-agent)",
      hakka: "reserved"
    },
    mandarin: { ...prevMandarin },
    taigi: { ...(prevManifest.taigi || {}) },
    hakka: { ...(prevManifest.hakka || {}) }
  };

  const targetChannels =
    CHANNEL_ARG === "all"
      ? Object.values(data.channels)
          .filter((c) => c.enabled)
          .map((c) => c.id)
      : [CHANNEL_ARG];

  for (const channelId of targetChannels) {
    const ch = data.channels[channelId];
    if (!ch) {
      console.warn(`略過未知聲道：${channelId}`);
      continue;
    }

    const audioDir = path.join(ROOT, ch.audioBasePath);
    fs.mkdirSync(audioDir, { recursive: true });

    const tasks = collectChannelScripts(data, channelId);
    let generated = 0;
    let skipped = 0;
    const validFiles = new Set();

    console.log(`\n=== 聲道 [${channelId}]（${ch.name}）共 ${tasks.length} 段台詞 ===`);

    for (let i = 0; i < tasks.length; i++) {
      const { key, text } = tasks[i];
      const hash = hashText(text);
      const fileName = `${key}.mp3`;
      const filePath = path.join(audioDir, fileName);
      const prevEntry = nextManifest[channelId] && nextManifest[channelId][key];
      validFiles.add(fileName);

      if (TARGET_KEYS && !TARGET_KEYS.has(key)) {
        continue;
      }

      const isUpToDate =
        !FORCE_ALL &&
        !TARGET_KEYS &&
        prevEntry &&
        prevEntry.hash === hash &&
        prevEntry.file === fileName &&
        fs.existsSync(filePath) &&
        fs.statSync(filePath).size > 500;

      if (isUpToDate) {
        skipped += 1;
        continue;
      }

      if (LIMIT_ARG > 0 && generated >= LIMIT_ARG) {
        console.log(`已達本次測試上限 (--limit=${LIMIT_ARG})，其餘段落待下次執行繼續補齊。`);
        break;
      }

      console.log(`[${i + 1}/${tasks.length}] 生成 ${channelId}/${fileName}...`);
      await synthesizeByChannel(channelId, text, filePath);
      generated += 1;

      nextManifest[channelId][key] = { file: fileName, hash };
      writeManifest(nextManifest);

      // 意傳媠聲限流每分鐘 3 句，間隔 21 秒避免被擋
      const delayMs = channelId === "taigi" ? 21000 : 150;
      if (i + 1 < tasks.length && (LIMIT_ARG === 0 || generated < LIMIT_ARG)) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    // 完整跑完才清理已刪除空間的廢棄 MP3
    if (LIMIT_ARG === 0 && !TARGET_KEYS) {
      for (const file of fs.readdirSync(audioDir)) {
        if (file.endsWith(".mp3") && !validFiles.has(file)) {
          fs.unlinkSync(path.join(audioDir, file));
          console.log(`[清理] 移除廢棄音檔：${channelId}/${file}`);
        }
      }
    }

    console.log(`聲道 [${channelId}] 完成：新增/更新 ${generated} 個、略過未變更 ${skipped} 個。`);
  }

  writeManifest(nextManifest);
  console.log(`\n已更新多語音檔清單：${MANIFEST_PATH}`);
}

main().catch((err) => {
  console.error("生成語音失敗:", err.message || err);
  process.exit(1);
});
