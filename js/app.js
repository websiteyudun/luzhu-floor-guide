/**
 * 桃園市蘆竹地政事務所 — 樓層與空間配置多語語音導覽核心控制腳本
 * 架構：
 * 1. 保留機關主吉祥物「竹竹」，提供「國語 / 台語」雙聲道切換，並完整預留「客語」即插即用擴充架構
 * 2. 雙軌導覽：樓層分頁（總覽 / 1F / 2F / 3F）＋洽公需求快搜與快捷按鈕
 * 3. 互動式平面圖熱點定位、縮放、分類篩選、邊緣提示防裁切與全樓層自動帶逛
 * 4. 混合語音引擎：
 *    - 國語聲道：優先播放文字指紋相符的台灣 AI 預錄 MP3，無檔時自動退回瀏覽器 zh-TW 語音
 *    - 台語聲道：優先播放意傳媠聲台語預錄 MP3，若個別空間尚未產出則溫和降級播國語預錄音檔
 *    - 客語聲道：已預留通道與清單格式，日後接上客語 API 即可直接啟用
 */

(function () {
  "use strict";

  const DATA = window.GUIDE_DATA;
  if (!DATA) return;

  // =========================================================================
  // 應用程式狀態
  // =========================================================================
  const state = {
    channelId: "mandarin", // 'mandarin' | 'taigi' | 'hakka'
    floorId: "1f", // 'overview' | '1f' | '2f' | '3f'
    spotId: null, // null 表示該樓層總覽；否則為特定空間 ID
    categoryFilter: "all",
    zoomLevel: 100,
    speechRate: 1.0,
    autoPlayOnSelect: true,
    isAutoTouring: false,
    fontScale: "normal", // 'normal' | 'large' | 'xlarge'
    manualVoiceUriByChannel: {
      mandarin: "auto",
      taigi: "auto",
      hakka: "auto"
    }
  };

  // =========================================================================
  // DOM 參照快取
  // =========================================================================
  const dom = {
    root: document.documentElement,
    body: document.body,
    headerBrandAvatar: document.getElementById("headerBrandAvatar"),
    headerChannelSwitch: document.getElementById("headerChannelSwitch"),
    channelChoiceGrid: document.getElementById("channelChoiceGrid"),
    hakkaReservedBadge: document.getElementById("hakkaReservedBadge"),
    fontLargeBtn: document.getElementById("fontLargeBtn"),
    fontXLargeBtn: document.getElementById("fontXLargeBtn"),
    welcomeAudioBtn: document.getElementById("welcomeAudioBtn"),
    spotSearchInput: document.getElementById("spotSearchInput"),
    searchResults: document.getElementById("searchResults"),
    quickActionsList: document.getElementById("quickActionsList"),
    floorTabs: document.querySelectorAll(".floor-tab"),
    overviewPanel: document.getElementById("overviewPanel"),
    overviewWelcomeText: document.getElementById("overviewWelcomeText"),
    playOverviewAllBtn: document.getElementById("playOverviewAllBtn"),
    buildingStack: document.getElementById("buildingStack"),
    floorMapPanel: document.getElementById("floorMapPanel"),
    currentFloorBadge: document.getElementById("currentFloorBadge"),
    currentFloorTitle: document.getElementById("currentFloorTitle"),
    currentFloorEn: document.getElementById("currentFloorEn"),
    floorOverviewSpeakBtn: document.getElementById("floorOverviewSpeakBtn"),
    autoTourBtn: document.getElementById("autoTourBtn"),
    zoomOutBtn: document.getElementById("zoomOutBtn"),
    zoomInBtn: document.getElementById("zoomInBtn"),
    zoomLevelText: document.getElementById("zoomLevelText"),
    filterPills: document.querySelectorAll(".filter-pill"),
    mapViewport: document.getElementById("mapViewport"),
    mapCanvas: document.getElementById("mapCanvas"),
    floorPlanImage: document.getElementById("floorPlanImage"),
    hotspotsLayer: document.getElementById("hotspotsLayer"),
    spotCountBadge: document.getElementById("spotCountBadge"),
    floorSpotsGrid: document.getElementById("floorSpotsGrid"),
    mascotStage: document.getElementById("mascotStage"),
    mascotPortrait: document.getElementById("mascotPortrait"),
    mascotName: document.getElementById("mascotName"),
    mascotVoiceTag: document.getElementById("mascotVoiceTag"),
    mascotRoleText: document.getElementById("mascotRoleText"),
    speakingStatusText: document.getElementById("speakingStatusText"),
    prevSpotBtn: document.getElementById("prevSpotBtn"),
    playPauseBtn: document.getElementById("playPauseBtn"),
    playPauseIcon: document.getElementById("playPauseIcon"),
    playPauseLabel: document.getElementById("playPauseLabel"),
    stopAudioBtn: document.getElementById("stopAudioBtn"),
    nextSpotBtn: document.getElementById("nextSpotBtn"),
    audioProgressBar: document.getElementById("audioProgressBar"),
    speedBtns: document.querySelectorAll(".speed-btn"),
    autoPlayOnSelect: document.getElementById("autoPlayOnSelect"),
    voiceSelect: document.getElementById("voiceSelect"),
    testVoiceBtn: document.getElementById("testVoiceBtn"),
    voiceSelectorRow: document.querySelector(".voice-selector-row"),
    voiceQualityHint: document.getElementById("voiceQualityHint"),
    activeSpotFloorBadge: document.getElementById("activeSpotFloorBadge"),
    activeSpotCategoryBadge: document.getElementById("activeSpotCategoryBadge"),
    tourStepCounter: document.getElementById("tourStepCounter"),
    activeSpotTitle: document.getElementById("activeSpotTitle"),
    activeSpotEn: document.getElementById("activeSpotEn"),
    speechBubble: document.getElementById("speechBubble"),
    spotLocationHint: document.getElementById("spotLocationHint"),
    spotServicesList: document.getElementById("spotServicesList"),
    spotTipBox: document.getElementById("spotTipBox"),
    spotTipText: document.getElementById("spotTipText"),
    guideColumn: document.getElementById("guideColumn"),
    dockAvatar: document.getElementById("dockAvatar"),
    dockFloorBadge: document.getElementById("dockFloorBadge"),
    dockStatus: document.getElementById("dockStatus"),
    dockSpotTitle: document.getElementById("dockSpotTitle"),
    dockPlayBtn: document.getElementById("dockPlayBtn"),
    dockJumpBtn: document.getElementById("dockJumpBtn")
  };

  function getEnabledChannels() {
    return Object.values(DATA.channels).filter((ch) => ch.enabled);
  }

  function getChannelScript(scriptObj, channelId) {
    if (!scriptObj) return "";
    if (typeof scriptObj === "string") return scriptObj;
    return scriptObj[channelId] || scriptObj.mandarin || "";
  }

  // =========================================================================
  // 多語混合語音引擎（預錄 MP3 優先 ＋ 文字指紋防呆 ＋ 瀏覽器 zh-TW 備援）
  // =========================================================================
  class MultiChannelVoiceEngine {
    constructor() {
      this.synth = "speechSynthesis" in window ? window.speechSynthesis : null;
      this.audioEl = new Audio();
      this.usingAudioFile = false;
      this.voices = [];
      this.isSpeaking = false;
      this.isPaused = false;
      this.sentences = [];
      this.currentIndex = 0;
      this.playSessionId = 0;
      this.chunkTimer = null;
      this.currentChannelId = "mandarin";
      this.rate = 1.0;
      this.onStateChange = () => {};
      this.onSentenceChange = () => {};
      this.onComplete = () => {};
      this.onVoicesReady = () => {};

      if (this.synth) {
        this.loadVoices();
        if (typeof this.synth.onvoiceschanged !== "undefined") {
          this.synth.onvoiceschanged = () => this.loadVoices();
        }
        setTimeout(() => this.loadVoices(), 450);
      }
    }

    loadVoices() {
      if (!this.synth) return;
      const list = this.synth.getVoices() || [];
      if (list.length > 0) {
        this.voices = list;
        this.onVoicesReady(this.getTaiwanVoices());
      }
    }

    normalizeLang(lang) {
      return (lang || "").trim().toLowerCase().replace("_", "-");
    }

    isStrictZhTW(voice) {
      const lang = this.normalizeLang(voice.lang);
      return lang === "zh-tw" || lang.startsWith("zh-hant-tw");
    }

    getNaturalnessTier(voice) {
      if (!voice) return 0;
      const name = (voice.name || "").toLowerCase();
      if (/natural|neural|hsiaochen|yunjhe|hsiaoyu|曉臻|雲哲|曉雨/.test(name)) return 3;
      if (/google|meijia|美佳|li-mu|eddy|reed/.test(name) || voice.localService === false) return 2;
      return 1;
    }

    getTaiwanVoices() {
      const strictTw = this.voices.filter((v) => this.isStrictZhTW(v));
      const pool =
        strictTw.length > 0
          ? strictTw
          : this.voices.filter((v) => this.normalizeLang(v.lang).startsWith("zh"));
      return [...pool].sort((a, b) => {
        const diff = this.getNaturalnessTier(b) - this.getNaturalnessTier(a);
        return diff !== 0 ? diff : (a.name || "").localeCompare(b.name || "");
      });
    }

    pickBestMandarinVoice() {
      const manualUri = state.manualVoiceUriByChannel.mandarin;
      if (manualUri && manualUri !== "auto") {
        const chosen = this.voices.find((v) => v.voiceURI === manualUri);
        if (chosen) return { voice: chosen, isManual: true, isLocked: false };
      }

      const candidates = this.getTaiwanVoices();
      if (candidates.length === 0) return { voice: null, isManual: false, isLocked: false };

      const prefs = DATA.channels.mandarin.voicePrefs;
      const lockedMatch = candidates.find((v) =>
        (prefs.lockedKeywords || []).some((kw) =>
          (v.name || "").toLowerCase().includes(kw.toLowerCase())
        )
      );
      if (lockedMatch) return { voice: lockedMatch, isManual: false, isLocked: true };

      return { voice: candidates[0], isManual: false, isLocked: false };
    }

    formatVoiceDisplayName(voice, includeRaw = false) {
      if (!voice) return "瀏覽器預設台灣中文";
      const n = voice.name || "";
      const tier = this.getNaturalnessTier(voice);
      const badge = tier === 3 ? "★ 自然AI" : tier === 2 ? "★ 自然" : "內建";
      let friendly = n;
      if (/HsiaoChen/i.test(n)) friendly = "Microsoft 曉臻（台灣女聲）";
      else if (/YunJhe/i.test(n)) friendly = "Microsoft 雲哲（台灣男聲）";
      else if (/HsiaoYu/i.test(n)) friendly = "Microsoft 曉雨（台灣女聲）";
      else if (/Yating/i.test(n)) friendly = "Microsoft 雅婷（台灣女聲）";
      else if (/Zhiwei/i.test(n)) friendly = "Microsoft 志威（台灣男聲）";
      else if (/Hanhan/i.test(n)) friendly = "Microsoft 涵涵（台灣女聲）";
      else if (/Google.*臺灣|Google.*TW|Google 國語/i.test(n)) friendly = "Google 國語（臺灣）";
      else if (/Meijia/i.test(n)) friendly = "Apple 美佳（台灣女聲）";
      return includeRaw && friendly !== n ? `[${badge}] ${friendly} · ${n}` : `[${badge}] ${friendly}`;
    }

    hashText(text) {
      const normalized = String(text || "").trim().replace(/\s+/g, " ");
      let h = 0x811c9dc5;
      for (let i = 0; i < normalized.length; i++) {
        h ^= normalized.charCodeAt(i);
        h = Math.imul(h, 0x01000193);
      }
      return (h >>> 0).toString(16).padStart(8, "0");
    }

    getManifestMap(channelId) {
      if (!window.AUDIO_MANIFEST) return null;
      if (window.AUDIO_MANIFEST[channelId]) return window.AUDIO_MANIFEST[channelId];
      // 相容舊版清單鍵值（mandarin -> zhuzhu）
      if (channelId === "mandarin" && window.AUDIO_MANIFEST.zhuzhu) {
        return window.AUDIO_MANIFEST.zhuzhu;
      }
      return null;
    }

    hasValidStaticAudio(channelId, audioKey, text) {
      const map = this.getManifestMap(channelId);
      if (!audioKey || !map || !map[audioKey]) return null;
      const entry = map[audioKey];
      if (typeof entry === "string") return entry;
      if (entry.file && entry.hash === this.hashText(text)) {
        return entry.file;
      }
      return null;
    }

    splitSentences(text) {
      const cleaned = (text || "").trim();
      if (!cleaned) return [];
      const parts = cleaned.match(/[^。！？；!?;]+[。！？；!?;]?/g);
      return parts ? parts.map((s) => s.trim()).filter(Boolean) : [cleaned];
    }

    speak(text, channelId, rate = 1.0, audioKey = null, fallbackMandarinText = null) {
      this.stop(true);
      this.sentences = this.splitSentences(text);
      if (this.sentences.length === 0) return;

      this.currentChannelId = channelId;
      this.rate = rate;
      this.currentIndex = 0;
      this.playSessionId += 1;
      const session = this.playSessionId;
      const channel = DATA.channels[channelId];

      // 1. 優先播放目前聲道對應且文字指紋一致的預錄 MP3
      const matchedFile = this.hasValidStaticAudio(channelId, audioKey, text);
      if (matchedFile) {
        this._playStaticAudio(
          channel.audioBasePath + matchedFile,
          session,
          `竹竹（${channel.shortName}）為您導覽中…`,
          () => this._fallbackAfterStaticFail(session, channelId, audioKey, fallbackMandarinText)
        );
        return;
      }

      // 2. 若台語／客語尚未產出此空間 MP3，優先溫和降級播放國語預錄 MP3（不拿國語語音硬唸台語漢字）
      if (channelId !== "mandarin" && fallbackMandarinText) {
        const fallbackFile = this.hasValidStaticAudio("mandarin", audioKey, fallbackMandarinText);
        if (fallbackFile) {
          this._playStaticAudio(
            DATA.channels.mandarin.audioBasePath + fallbackFile,
            session,
            `此空間${channel.shortName}音檔建置中，暫以國語導覽…`,
            () => {
              this.sentences = this.splitSentences(fallbackMandarinText);
              this._speakWithWebSpeech(session);
            }
          );
          return;
        }
      }

      // 3. 退回瀏覽器台灣中文語音
      if (channelId !== "mandarin" && fallbackMandarinText) {
        this.sentences = this.splitSentences(fallbackMandarinText);
      }
      this._speakWithWebSpeech(session);
    }

    _fallbackAfterStaticFail(session, channelId, audioKey, fallbackMandarinText) {
      if (channelId !== "mandarin" && fallbackMandarinText) {
        const fallbackFile = this.hasValidStaticAudio("mandarin", audioKey, fallbackMandarinText);
        if (fallbackFile) {
          this._playStaticAudio(
            DATA.channels.mandarin.audioBasePath + fallbackFile,
            session,
            "音檔載入異常，改以國語語音導覽…",
            () => this._speakWithWebSpeech(session)
          );
          return;
        }
      }
      this._speakWithWebSpeech(session);
    }

    _playStaticAudio(src, session, statusMsg, fallbackFn) {
      this.usingAudioFile = true;
      this.isSpeaking = true;
      this.isPaused = false;
      this.audioEl.src = src;
      this.audioEl.playbackRate = this.rate;

      this.audioEl.ontimeupdate = () => {
        if (session !== this.playSessionId || !this.audioEl.duration) return;
        const ratio = this.audioEl.currentTime / this.audioEl.duration;
        const idx = Math.min(this.sentences.length - 1, Math.floor(ratio * this.sentences.length));
        this.onSentenceChange(idx, this.sentences.length);
      };

      this.audioEl.onended = () => {
        if (session !== this.playSessionId) return;
        this.usingAudioFile = false;
        this.isSpeaking = false;
        this.isPaused = false;
        this.onSentenceChange(-1, this.sentences.length);
        this.onStateChange({
          speaking: false,
          paused: false,
          message: "導覽播放完畢，點選其他空間繼續聽介紹"
        });
        this.onComplete();
      };

      this.audioEl.onerror = () => {
        if (session !== this.playSessionId) return;
        this.usingAudioFile = false;
        fallbackFn();
      };

      this.onStateChange({ speaking: true, paused: false, message: statusMsg });

      this.audioEl.play().catch(() => {
        if (session !== this.playSessionId) return;
        this.usingAudioFile = false;
        fallbackFn();
      });
    }

    _speakWithWebSpeech(session) {
      if (!this.synth) {
        this.isSpeaking = false;
        this.onStateChange({
          speaking: false,
          paused: false,
          message: "此瀏覽器不支援語音朗讀功能，請直接閱讀文字導覽"
        });
        return;
      }

      this.usingAudioFile = false;
      this.isSpeaking = true;
      this.isPaused = false;
      this.onStateChange({
        speaking: true,
        paused: false,
        message: "竹竹正在為您語音導覽中…"
      });
      this._speakChunk(session);
    }

    _speakChunk(session) {
      if (session !== this.playSessionId) return;
      if (this.currentIndex >= this.sentences.length) {
        this.isSpeaking = false;
        this.isPaused = false;
        this.onSentenceChange(-1, this.sentences.length);
        this.onStateChange({
          speaking: false,
          paused: false,
          message: "導覽播放完畢，點選其他空間繼續聽介紹"
        });
        this.onComplete();
        return;
      }

      const utter = new SpeechSynthesisUtterance(this.sentences[this.currentIndex]);
      utter.lang = "zh-TW";
      const { voice } = this.pickBestMandarinVoice();
      if (voice) utter.voice = voice;
      utter.rate = Math.max(0.7, Math.min(1.4, this.rate));
      utter.pitch = 1.0;

      this.onSentenceChange(this.currentIndex, this.sentences.length);

      utter.onend = () => {
        if (session !== this.playSessionId) return;
        this.currentIndex += 1;
        this.chunkTimer = setTimeout(() => this._speakChunk(session), 160);
      };

      utter.onerror = (ev) => {
        if (session !== this.playSessionId) return;
        if (ev.error === "interrupted" || ev.error === "canceled") return;
        this.isSpeaking = false;
        this.isPaused = false;
        this.onStateChange({
          speaking: false,
          paused: false,
          message: "語音播放中斷，請再點擊一次播放按鈕"
        });
      };

      this.synth.speak(utter);
    }

    pause() {
      if (!this.isSpeaking || this.isPaused) return;
      if (this.usingAudioFile) this.audioEl.pause();
      else if (this.synth) this.synth.pause();
      this.isPaused = true;
      this.onStateChange({ speaking: true, paused: true, message: "語音已暫停，點擊繼續播放" });
    }

    resume() {
      if (!this.isSpeaking || !this.isPaused) return;
      if (this.usingAudioFile) this.audioEl.play().catch(() => {});
      else if (this.synth) this.synth.resume();
      this.isPaused = false;
      this.onStateChange({
        speaking: true,
        paused: false,
        message: `竹竹（${DATA.channels[this.currentChannelId].shortName}）繼續為您導覽中…`
      });
    }

    stop(silent = false) {
      this.playSessionId += 1;
      if (this.chunkTimer) {
        clearTimeout(this.chunkTimer);
        this.chunkTimer = null;
      }
      if (this.usingAudioFile) {
        this.audioEl.pause();
        this.audioEl.currentTime = 0;
        this.usingAudioFile = false;
      }
      if (this.synth) this.synth.cancel();
      this.isSpeaking = false;
      this.isPaused = false;
      if (!silent) {
        this.onSentenceChange(-1, this.sentences.length || 1);
        this.onStateChange({
          speaking: false,
          paused: false,
          message: "已停止播放，點擊按鈕重新開始導覽"
        });
      }
    }
  }

  const voiceEngine = new MultiChannelVoiceEngine();

  // =========================================================================
  // 取得目前焦點內容
  // =========================================================================
  function getCurrentContext() {
    const ch = DATA.channels[state.channelId];

    if (state.floorId === "overview") {
      const mandarinFull = `${DATA.channels.mandarin.greeting} ${DATA.agency.welcomeSummary.mandarin}`;
      const currentFull = `${ch.greeting} ${getChannelScript(DATA.agency.welcomeSummary, state.channelId)}`;
      return {
        audioKey: "overview-overview",
        floorLabel: "全館",
        categoryLabel: "大樓總覽",
        title: "桃園市蘆竹地政事務所｜全館導覽",
        englishName: "Luzhu Land Office — 1F to 3F Directory",
        script: currentFull,
        mandarinScript: mandarinFull,
        locationHint: "本所共分為一樓（登記與櫃檯）、二樓（地價與行政）、三樓（測量與資訊）",
        services: [
          "1F：服務台、全功能櫃檯（謄本、規費、收件）、稅務櫃檯、登記課、哺集乳室",
          "2F：地價課（實價登錄）、行政課、檔案閱覽處、人事室、會計室、會議室",
          "3F：測量課（土地鑑界分割）、補正櫃台、資訊課、電腦教室、地籍圖庫",
          "全館 1F～3F 皆設有電梯、茶水間、男女化妝室與性別友善廁所"
        ],
        tip: "您可以直接點選上方『熱門洽公按鈕』，或切換國語／台語聲道聽竹竹帶路！",
        stepText: "全館總覽"
      };
    }

    const floor = DATA.floors[state.floorId];
    if (!state.spotId) {
      return {
        audioKey: `overview-${floor.id}`,
        floorLabel: floor.shortLabel,
        categoryLabel: "樓層總覽",
        title: floor.title,
        englishName: floor.englishTitle,
        script: getChannelScript(floor.overviewScript, state.channelId),
        mandarinScript: getChannelScript(floor.overviewScript, "mandarin"),
        locationHint: floor.summary,
        services: floor.highlights.map((h) => `重點區域：${h}`),
        tip: "點擊左側平面圖任一彩色圓點，或點選『帶逛本層』，就能聽竹竹逐一介紹每個空間！",
        stepText: `${floor.shortLabel} 總覽`
      };
    }

    const idx = floor.spots.findIndex((s) => s.id === state.spotId);
    const spot = floor.spots[idx] || floor.spots[0];
    return {
      audioKey: spot.id,
      floorLabel: floor.shortLabel,
      categoryLabel: spot.categoryLabel,
      title: spot.name,
      englishName: spot.englishName,
      script: getChannelScript(spot.script, state.channelId),
      mandarinScript: getChannelScript(spot.script, "mandarin"),
      locationHint: spot.locationHint,
      services: spot.services,
      tip: spot.tip,
      stepText: `第 ${idx + 1} / ${floor.spots.length} 站`
    };
  }

  // =========================================================================
  // 畫面渲染函式
  // =========================================================================
  function renderChannelSelectors() {
    const enabledChannels = getEnabledChannels();

    // 若客語尚未啟用，顯示「籌備中」徽章；未來啟用後自動隱藏該徽章並長出第三顆按鈕
    if (dom.hakkaReservedBadge) {
      dom.hakkaReservedBadge.classList.toggle("hidden", Boolean(DATA.channels.hakka && DATA.channels.hakka.enabled));
    }

    // 頂部膠囊切換器
    if (dom.headerChannelSwitch) {
      dom.headerChannelSwitch.innerHTML = "";
      enabledChannels.forEach((ch) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "guide-pill-btn";
        btn.setAttribute("data-select-channel", ch.id);
        btn.setAttribute("aria-pressed", String(ch.id === state.channelId));
        btn.innerHTML = `<span aria-hidden="true">${ch.icon}</span><span>${ch.shortName}</span>`;
        btn.addEventListener("click", () => selectChannel(ch.id));
        dom.headerChannelSwitch.appendChild(btn);
      });
    }

    // 右側導覽台大卡片切換器
    if (dom.channelChoiceGrid) {
      dom.channelChoiceGrid.innerHTML = "";
      enabledChannels.forEach((ch) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "guide-choice-card";
        card.setAttribute("data-select-channel", ch.id);
        card.setAttribute("role", "radio");
        card.setAttribute("aria-checked", String(ch.id === state.channelId));
        card.innerHTML = `
          <span class="channel-icon-badge" aria-hidden="true">${ch.icon}</span>
          <div class="choice-meta">
            <strong>${ch.name}</strong>
            <span>${ch.subtitle}</span>
          </div>
        `;
        card.addEventListener("click", () => selectChannel(ch.id));
        dom.channelChoiceGrid.appendChild(card);
      });
    }
  }

  function renderChannelUI() {
    const ch = DATA.channels[state.channelId];
    dom.body.setAttribute("data-channel", ch.id);
    dom.mascotPortrait.src = DATA.mascot.avatar;
    dom.mascotName.textContent = DATA.mascot.name;
    dom.mascotVoiceTag.textContent = ch.badge;
    dom.mascotRoleText.textContent = `${DATA.mascot.role}・${ch.name}`;
    if (dom.dockAvatar) dom.dockAvatar.src = DATA.mascot.avatar;
    if (dom.dockStatus) dom.dockStatus.textContent = `竹竹（${ch.shortName}）隨時待命`;

    document.querySelectorAll("[data-select-channel]").forEach((btn) => {
      const active = btn.getAttribute("data-select-channel") === ch.id;
      btn.classList.toggle("active", active);
      if (btn.hasAttribute("aria-pressed")) btn.setAttribute("aria-pressed", String(active));
      if (btn.hasAttribute("aria-checked")) btn.setAttribute("aria-checked", String(active));
    });

    populateVoiceDropdown();
  }

  function populateVoiceDropdown() {
    const ch = DATA.channels[state.channelId];
    const isMandarin = state.channelId === "mandarin";

    // 僅國語聲道顯示瀏覽器 zh-TW 備援試聽選單；台語／客語直接顯示預錄語音狀態避免混淆
    if (dom.voiceSelectorRow) {
      dom.voiceSelectorRow.classList.toggle("hidden", !isMandarin);
    }

    if (isMandarin) {
      const twVoices = voiceEngine.getTaiwanVoices();
      const saved = state.manualVoiceUriByChannel.mandarin || "auto";
      state.manualVoiceUriByChannel.mandarin = "auto";
      const { voice: autoVoice, isLocked } = voiceEngine.pickBestMandarinVoice();
      state.manualVoiceUriByChannel.mandarin = saved;

      dom.voiceSelect.innerHTML = "";
      const autoOpt = document.createElement("option");
      autoOpt.value = "auto";
      autoOpt.textContent = autoVoice
        ? `${isLocked ? "備援鎖定" : "備援自動"}：${voiceEngine.formatVoiceDisplayName(autoVoice)}`
        : "自動挑選台灣中文備援聲線";
      dom.voiceSelect.appendChild(autoOpt);

      twVoices.forEach((v) => {
        const opt = document.createElement("option");
        opt.value = v.voiceURI;
        opt.textContent = voiceEngine.formatVoiceDisplayName(v, true);
        dom.voiceSelect.appendChild(opt);
      });

      dom.voiceSelect.value = saved;
      if (dom.voiceSelect.value !== saved) {
        dom.voiceSelect.value = "auto";
        state.manualVoiceUriByChannel.mandarin = "auto";
      }
    }

    updateVoiceQualityHint();
  }

  function updateVoiceQualityHint() {
    if (!dom.voiceQualityHint) return;
    const ch = DATA.channels[state.channelId];
    const map = voiceEngine.getManifestMap(state.channelId);
    const count = map ? Object.keys(map).length : 0;

    dom.voiceQualityHint.classList.remove("is-natural", "is-legacy");
    dom.voiceQualityHint.classList.add("is-natural");

    if (state.channelId === "mandarin") {
      dom.voiceQualityHint.textContent =
        count > 0
          ? `已啟用「國語聲道」預錄台灣 AI 女聲（共 ${count} 段，手機與電腦音質一致）。`
          : "目前使用瀏覽器內建台灣國語語音。";
    } else if (state.channelId === "taigi") {
      dom.voiceQualityHint.textContent =
        count > 0
          ? `已啟用「台語聲道」意傳媠聲預錄語音（已完成 ${count} 段；尚未產出段落將暫以國語導覽）。`
          : "台語語音檔尚在建置中，目前點擊播放將暫以國語導覽。";
    } else {
      dom.voiceQualityHint.textContent =
        count > 0
          ? `已啟用「${ch.name}」預錄語音（共 ${count} 段）。`
          : `${ch.name}語音建置中，暫以國語導覽。`;
    }
  }

  function renderQuickActions() {
    dom.quickActionsList.innerHTML = "";
    DATA.quickActions.forEach((item) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "quick-action-pill";
      btn.innerHTML = `
        <span aria-hidden="true">${item.icon}</span>
        <span>${item.label}</span>
        <span class="quick-tag">${item.tag}</span>
      `;
      btn.addEventListener("click", () => {
        let targetFloor = item.floorId;
        let targetSpot = item.spotId;
        if (item.label === "性別友善廁所" && state.floorId !== "overview") {
          targetFloor = state.floorId;
          targetSpot = `${state.floorId}-restroom`;
        }
        stopAutoTour();
        selectLocation(targetFloor, targetSpot, state.autoPlayOnSelect);
      });
      dom.quickActionsList.appendChild(btn);
    });
  }

  function renderBuildingOverview() {
    dom.overviewWelcomeText.textContent = getChannelScript(DATA.agency.welcomeSummary, state.channelId);
    dom.buildingStack.innerHTML = "";

    ["3f", "2f", "1f"].forEach((fId) => {
      const floor = DATA.floors[fId];
      const card = document.createElement("div");
      card.className = "building-floor-card";
      card.innerHTML = `
        <div class="building-floor-num">
          <strong>${floor.shortLabel}</strong>
          <span>${floor.spots.length} 個空間</span>
        </div>
        <div class="building-floor-info">
          <h3>${floor.title}</h3>
          <p>${floor.summary}</p>
          <div class="building-floor-tags">
            ${floor.highlights.map((tag) => `<span class="building-floor-tag">${tag}</span>`).join("")}
          </div>
        </div>
        <div class="building-floor-cta">
          <img class="building-thumb" src="${floor.image}" alt="${floor.title}平面圖縮圖" />
          <button type="button" class="enter-floor-btn" data-enter-floor="${fId}">進入 ${floor.shortLabel} 導覽 →</button>
        </div>
      `;
      card.querySelector(".enter-floor-btn").addEventListener("click", () => {
        stopAutoTour();
        selectLocation(fId, null, state.autoPlayOnSelect);
      });
      dom.buildingStack.appendChild(card);
    });
  }

  function renderFloorView() {
    dom.floorTabs.forEach((tab) => {
      const active = tab.getAttribute("data-floor") === state.floorId;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", String(active));
    });

    if (state.floorId === "overview") {
      dom.overviewPanel.classList.remove("hidden");
      dom.floorMapPanel.classList.add("hidden");
      return;
    }

    dom.overviewPanel.classList.add("hidden");
    dom.floorMapPanel.classList.remove("hidden");

    const floor = DATA.floors[state.floorId];
    dom.currentFloorBadge.textContent = floor.shortLabel;
    dom.currentFloorTitle.textContent = floor.title;
    dom.currentFloorEn.textContent = floor.englishTitle;
    dom.floorPlanImage.src = floor.image;
    dom.floorPlanImage.alt = `${floor.title} 平面配置圖`;

    renderHotspotsAndList(floor);
  }

  function renderHotspotsAndList(floor) {
    dom.hotspotsLayer.innerHTML = "";
    dom.floorSpotsGrid.innerHTML = "";

    const filteredCount = floor.spots.filter(
      (s) => state.categoryFilter === "all" || s.category === state.categoryFilter
    ).length;
    dom.spotCountBadge.textContent = `${filteredCount} 處`;

    floor.spots.forEach((spot, index) => {
      const num = index + 1;
      const isSelected = state.spotId === spot.id;
      const matchesFilter = state.categoryFilter === "all" || spot.category === state.categoryFilter;

      const edgeClasses = [];
      if (spot.x <= 18) edgeClasses.push("edge-left");
      else if (spot.x >= 78) edgeClasses.push("edge-right");
      if (spot.y <= 14) edgeClasses.push("edge-top");

      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = `hotspot-pin${isSelected ? " active" : ""}${!matchesFilter ? " dimmed" : ""}${
        edgeClasses.length ? " " + edgeClasses.join(" ") : ""
      }`;
      pin.dataset.cat = spot.category;
      pin.dataset.spotId = spot.id;
      pin.style.left = `${spot.x}%`;
      pin.style.top = `${spot.y}%`;
      pin.setAttribute("aria-label", `${floor.shortLabel} ${spot.name}`);
      pin.innerHTML = `<span>${num}</span><span class="hotspot-tooltip">${spot.name}</span>`;
      pin.addEventListener("click", () => {
        stopAutoTour();
        selectLocation(floor.id, spot.id, state.autoPlayOnSelect);
      });
      dom.hotspotsLayer.appendChild(pin);

      if (matchesFilter) {
        const chip = document.createElement("button");
        chip.type = "button";
        chip.className = `spot-chip-card${isSelected ? " active" : ""}`;
        chip.innerHTML = `
          <span class="spot-num-dot" data-cat="${spot.category}">${num}</span>
          <span class="spot-chip-text">
            <span class="spot-chip-name">${spot.name}</span>
            <span class="spot-chip-cat">${spot.categoryLabel}</span>
          </span>
        `;
        chip.addEventListener("click", () => {
          stopAutoTour();
          selectLocation(floor.id, spot.id, state.autoPlayOnSelect);
        });
        dom.floorSpotsGrid.appendChild(chip);
      }
    });
  }

  function renderDialogueAndDetails() {
    const ctx = getCurrentContext();
    dom.activeSpotFloorBadge.textContent = ctx.floorLabel;
    dom.activeSpotCategoryBadge.textContent = ctx.categoryLabel;
    dom.tourStepCounter.textContent = ctx.stepText;
    dom.activeSpotTitle.textContent = ctx.title;
    dom.activeSpotEn.textContent = ctx.englishName;
    if (dom.dockFloorBadge) dom.dockFloorBadge.textContent = ctx.floorLabel;
    if (dom.dockSpotTitle) dom.dockSpotTitle.textContent = ctx.title;

    const sentences = voiceEngine.splitSentences(ctx.script);
    dom.speechBubble.innerHTML = sentences
      .map((s, idx) => `<span class="speech-sentence" data-sentence-idx="${idx}">${escapeHtml(s)}</span>`)
      .join("");

    dom.spotLocationHint.textContent = ctx.locationHint;
    dom.spotServicesList.innerHTML = ctx.services.map((item) => `<li>${escapeHtml(item)}</li>`).join("");

    if (ctx.tip) {
      dom.spotTipBox.classList.remove("hidden");
      dom.spotTipText.textContent = ctx.tip;
    } else {
      dom.spotTipBox.classList.add("hidden");
    }

    dom.audioProgressBar.style.width = "0%";
  }

  function highlightSentence(activeIdx, total) {
    const spans = dom.speechBubble.querySelectorAll(".speech-sentence");
    spans.forEach((span, idx) => {
      span.classList.toggle("speaking-now", idx === activeIdx);
    });
    if (activeIdx >= 0 && total > 0) {
      dom.audioProgressBar.style.width = `${Math.min(100, Math.round(((activeIdx + 1) / total) * 100))}%`;
    } else if (activeIdx === -1) {
      dom.audioProgressBar.style.width = "100%";
    }
  }

  function updateAudioButtonUI({ speaking, paused, message }) {
    const isActivelySpeaking = speaking && !paused;
    const ch = DATA.channels[state.channelId];
    dom.mascotStage.classList.toggle("is-speaking", isActivelySpeaking);
    dom.speakingStatusText.textContent = message;

    if (isActivelySpeaking) {
      dom.playPauseIcon.textContent = "⏸";
      dom.playPauseLabel.textContent = "暫停導覽";
      if (dom.dockPlayBtn) dom.dockPlayBtn.textContent = "⏸ 暫停";
      if (dom.dockStatus) dom.dockStatus.textContent = `竹竹（${ch.shortName}）導覽中…`;
    } else if (speaking && paused) {
      dom.playPauseIcon.textContent = "▶";
      dom.playPauseLabel.textContent = "繼續播放";
      if (dom.dockPlayBtn) dom.dockPlayBtn.textContent = "▶ 繼續";
      if (dom.dockStatus) dom.dockStatus.textContent = "語音已暫停";
    } else {
      dom.playPauseIcon.textContent = "▶";
      dom.playPauseLabel.textContent = "開始語音導覽";
      if (dom.dockPlayBtn) dom.dockPlayBtn.textContent = "▶ 播放";
      if (dom.dockStatus) dom.dockStatus.textContent = `竹竹（${ch.shortName}）隨時待命`;
    }
  }

  // =========================================================================
  // 核心互動操作
  // =========================================================================
  function selectLocation(floorId, spotId, shouldSpeak = false) {
    state.floorId = floorId;
    state.spotId = spotId;

    voiceEngine.stop(true);
    updateAudioButtonUI({ speaking: false, paused: false, message: "準備就緒，點擊下方按鈕開始導覽" });

    renderFloorView();
    renderDialogueAndDetails();
    syncUrlHash();

    if (shouldSpeak) playCurrentScript();
  }

  function selectChannel(channelId) {
    const ch = DATA.channels[channelId];
    if (!ch || !ch.enabled || channelId === state.channelId) return;

    const wasSpeaking = voiceEngine.isSpeaking;
    state.channelId = channelId;

    voiceEngine.stop(true);
    renderChannelUI();
    renderBuildingOverview();
    renderDialogueAndDetails();
    syncUrlHash();

    if (wasSpeaking) {
      playCurrentScript();
    } else {
      updateAudioButtonUI({
        speaking: false,
        paused: false,
        message: `已切換為「${ch.name}」，點擊開始播放`
      });
    }
  }

  function playCurrentScript() {
    const ctx = getCurrentContext();
    voiceEngine.speak(ctx.script, state.channelId, state.speechRate, ctx.audioKey, ctx.mandarinScript);
  }

  function stepSpot(direction) {
    stopAutoTour();
    if (state.floorId === "overview") {
      selectLocation("1f", DATA.floors["1f"].spots[0].id, state.autoPlayOnSelect);
      return;
    }
    const floor = DATA.floors[state.floorId];
    const spots = floor.spots;
    if (!state.spotId) {
      const target = direction > 0 ? spots[0] : spots[spots.length - 1];
      selectLocation(floor.id, target.id, state.autoPlayOnSelect);
      return;
    }
    const currIdx = spots.findIndex((s) => s.id === state.spotId);
    const nextIdx = (currIdx + direction + spots.length) % spots.length;
    selectLocation(floor.id, spots[nextIdx].id, state.autoPlayOnSelect);
  }

  function startAutoTour() {
    if (state.floorId === "overview") state.floorId = "1f";
    state.isAutoTouring = true;
    dom.autoTourBtn.classList.add("is-active");
    dom.autoTourBtn.innerHTML = "<span>⏹</span> 停止帶逛";
    selectLocation(state.floorId, null, true);
  }

  function stopAutoTour() {
    if (!state.isAutoTouring) return;
    state.isAutoTouring = false;
    dom.autoTourBtn.classList.remove("is-active");
    dom.autoTourBtn.innerHTML = "<span>🚶</span> 帶逛本層";
  }

  function handleAutoTourNext() {
    if (!state.isAutoTouring || state.floorId === "overview") return;
    const floor = DATA.floors[state.floorId];
    if (!state.spotId) {
      selectLocation(floor.id, floor.spots[0].id, true);
      return;
    }
    const currIdx = floor.spots.findIndex((s) => s.id === state.spotId);
    if (currIdx >= 0 && currIdx + 1 < floor.spots.length) {
      selectLocation(floor.id, floor.spots[currIdx + 1].id, true);
    } else {
      stopAutoTour();
      updateAudioButtonUI({
        speaking: false,
        paused: false,
        message: `${floor.shortLabel} 整層導覽已完成！歡迎切換其他樓層`
      });
    }
  }

  function setZoom(newZoom) {
    state.zoomLevel = Math.max(100, Math.min(160, newZoom));
    dom.mapCanvas.style.width = `${state.zoomLevel}%`;
    dom.zoomLevelText.textContent = `${state.zoomLevel}%`;
  }

  function runSearch(keyword) {
    const q = keyword.trim().toLowerCase();
    if (!q) {
      dom.searchResults.classList.add("hidden");
      dom.searchResults.innerHTML = "";
      return;
    }

    const matches = [];
    ["1f", "2f", "3f"].forEach((fId) => {
      const floor = DATA.floors[fId];
      floor.spots.forEach((spot) => {
        const haystack = [spot.name, spot.englishName, spot.categoryLabel, spot.locationHint, spot.tip, ...spot.services]
          .join(" ")
          .toLowerCase();
        if (haystack.includes(q)) matches.push({ floor, spot });
      });
    });

    dom.searchResults.innerHTML = "";
    if (matches.length === 0) {
      dom.searchResults.innerHTML = `<div class="search-result-item"><span class="search-result-desc">找不到「${escapeHtml(
        keyword
      )}」相關空間，建議改搜尋「謄本、登記、地價、測量、廁所」</span></div>`;
    } else {
      matches.slice(0, 10).forEach(({ floor, spot }) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "search-result-item";
        item.setAttribute("role", "option");
        item.innerHTML = `
          <div>
            <div class="search-result-title">${escapeHtml(spot.name)}</div>
            <div class="search-result-desc">${escapeHtml(spot.services[0] || spot.locationHint)}</div>
          </div>
          <span class="search-result-floor">${floor.shortLabel}</span>
        `;
        item.addEventListener("click", () => {
          dom.searchResults.classList.add("hidden");
          dom.spotSearchInput.value = "";
          stopAutoTour();
          selectLocation(floor.id, spot.id, state.autoPlayOnSelect);
        });
        dom.searchResults.appendChild(item);
      });
    }
    dom.searchResults.classList.remove("hidden");
  }

  function restoreFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const ch = params.get("lang") || params.get("channel");
    const f = params.get("floor");
    const s = params.get("spot");

    if (ch && DATA.channels[ch] && DATA.channels[ch].enabled) state.channelId = ch;
    if (f && (f === "overview" || DATA.floors[f])) state.floorId = f;
    if (s && state.floorId !== "overview") {
      if (DATA.floors[state.floorId].spots.some((item) => item.id === s)) state.spotId = s;
    }
  }

  function syncUrlHash() {
    try {
      const params = new URLSearchParams();
      params.set("floor", state.floorId);
      if (state.spotId) params.set("spot", state.spotId);
      params.set("lang", state.channelId);
      window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
    } catch (_) {}
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function applyFontScale(scale) {
    state.fontScale = scale;
    dom.root.classList.toggle("font-large", scale === "large");
    dom.root.classList.toggle("font-xlarge", scale === "xlarge");
    if (dom.fontLargeBtn) dom.fontLargeBtn.setAttribute("aria-pressed", String(scale === "large"));
    if (dom.fontXLargeBtn) dom.fontXLargeBtn.setAttribute("aria-pressed", String(scale === "xlarge"));
    try {
      localStorage.setItem("luzhu_guide_font_scale", scale);
    } catch (_) {}
  }

  function bindEvents() {
    dom.welcomeAudioBtn.addEventListener("click", () => {
      stopAutoTour();
      const ch = DATA.channels[state.channelId];
      dom.activeSpotFloorBadge.textContent = "歡迎";
      dom.activeSpotCategoryBadge.textContent = ch.name;
      dom.tourStepCounter.textContent = "導覽員招呼";
      dom.activeSpotTitle.textContent = `竹竹的${ch.shortName}歡迎導覽`;
      dom.activeSpotEn.textContent = "Welcome to Luzhu Land Office";
      const sentences = voiceEngine.splitSentences(ch.greeting);
      dom.speechBubble.innerHTML = sentences
        .map((s, idx) => `<span class="speech-sentence" data-sentence-idx="${idx}">${escapeHtml(s)}</span>`)
        .join("");
      voiceEngine.speak(ch.greeting, state.channelId, state.speechRate, "welcome", DATA.channels.mandarin.greeting);
    });

    [dom.fontLargeBtn, dom.fontXLargeBtn].forEach((btn) => {
      if (!btn) return;
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-font-scale");
        applyFontScale(state.fontScale === target ? "normal" : target);
      });
    });

    dom.floorTabs.forEach((tab) => {
      tab.addEventListener("click", () => {
        stopAutoTour();
        const floorId = tab.getAttribute("data-floor");
        state.categoryFilter = "all";
        dom.filterPills.forEach((p) =>
          p.classList.toggle("active", p.getAttribute("data-category") === "all")
        );
        selectLocation(floorId, null, false);
      });
    });

    dom.playOverviewAllBtn.addEventListener("click", () => {
      stopAutoTour();
      playCurrentScript();
    });

    dom.floorOverviewSpeakBtn.addEventListener("click", () => {
      stopAutoTour();
      selectLocation(state.floorId, null, true);
    });

    dom.autoTourBtn.addEventListener("click", () => {
      if (state.isAutoTouring) {
        stopAutoTour();
        voiceEngine.stop();
      } else {
        startAutoTour();
      }
    });

    dom.zoomInBtn.addEventListener("click", () => setZoom(state.zoomLevel + 20));
    dom.zoomOutBtn.addEventListener("click", () => setZoom(state.zoomLevel - 20));

    dom.filterPills.forEach((pill) => {
      pill.addEventListener("click", () => {
        state.categoryFilter = pill.getAttribute("data-category");
        dom.filterPills.forEach((p) => p.classList.toggle("active", p === pill));
        if (state.floorId !== "overview") renderHotspotsAndList(DATA.floors[state.floorId]);
      });
    });

    dom.playPauseBtn.addEventListener("click", () => {
      if (voiceEngine.isSpeaking && !voiceEngine.isPaused) voiceEngine.pause();
      else if (voiceEngine.isSpeaking && voiceEngine.isPaused) voiceEngine.resume();
      else playCurrentScript();
    });

    dom.stopAudioBtn.addEventListener("click", () => {
      stopAutoTour();
      voiceEngine.stop();
    });

    dom.prevSpotBtn.addEventListener("click", () => stepSpot(-1));
    dom.nextSpotBtn.addEventListener("click", () => stepSpot(1));

    dom.speedBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.speechRate = parseFloat(btn.getAttribute("data-rate")) || 1.0;
        dom.speedBtns.forEach((b) => b.classList.toggle("active", b === btn));
        if (voiceEngine.isSpeaking && !voiceEngine.isPaused) playCurrentScript();
      });
    });

    dom.autoPlayOnSelect.addEventListener("change", (e) => {
      state.autoPlayOnSelect = e.target.checked;
    });

    if (dom.voiceSelect) {
      dom.voiceSelect.addEventListener("change", (e) => {
        state.manualVoiceUriByChannel.mandarin = e.target.value;
        updateVoiceQualityHint();
      });
    }

    if (dom.testVoiceBtn) {
      dom.testVoiceBtn.addEventListener("click", () => {
        stopAutoTour();
        voiceEngine.speak(
          "哈囉您好！我是竹竹，這是國語備援聲線測試，歡迎蒞臨桃園市蘆竹地政事務所！",
          "mandarin",
          state.speechRate,
          null
        );
      });
    }

    dom.spotSearchInput.addEventListener("input", (e) => runSearch(e.target.value));
    dom.spotSearchInput.addEventListener("focus", (e) => {
      if (e.target.value.trim()) runSearch(e.target.value);
    });
    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-box-wrap")) dom.searchResults.classList.add("hidden");
    });

    if (dom.dockPlayBtn) {
      dom.dockPlayBtn.addEventListener("click", () => dom.playPauseBtn.click());
    }
    if (dom.dockJumpBtn && dom.guideColumn) {
      dom.dockJumpBtn.addEventListener("click", () => {
        dom.guideColumn.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }

    voiceEngine.onStateChange = updateAudioButtonUI;
    voiceEngine.onSentenceChange = highlightSentence;
    voiceEngine.onComplete = () => {
      if (state.isAutoTouring) setTimeout(() => handleAutoTourNext(), 700);
    };
    voiceEngine.onVoicesReady = () => populateVoiceDropdown();
  }

  function init() {
    try {
      const savedScale = localStorage.getItem("luzhu_guide_font_scale");
      if (savedScale === "large" || savedScale === "xlarge") applyFontScale(savedScale);
    } catch (_) {}
    restoreFromUrl();
    renderChannelSelectors();
    renderQuickActions();
    renderBuildingOverview();
    renderChannelUI();
    renderFloorView();
    renderDialogueAndDetails();
    bindEvents();
  }

  init();
})();
