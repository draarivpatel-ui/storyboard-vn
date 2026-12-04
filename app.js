/*
 * The Glass Meridian: app.js
 *
 * Browser controller connecting engine.js and game/script.rpy to index.html.
 * Handles the main menu, playable stage (SVG scene transitions, layered
 * character expressions, typewriter text, branching choices), save/load slots,
 * rollback, dialogue backlog, live narrative map drawer, ending gallery, and
 * the interactive Ren'Py script & story graph inspector.
 */
(function (root) {
  'use strict';

  var Engine = root.StoryEngine || (typeof require === 'function' ? require('./engine.js') : null);
  var Lab = root.NarrativeLab || (typeof require === 'function' ? require('./narrative-lab.js') : null);
  var STORAGE_PREFIX = 'glass-meridian:';
  var SLOT_COUNT = 6;
  var SVG_NS = 'http://www.w3.org/2000/svg';

  var ENDING_CATALOG = [
    {
      label: 'ending_meridian_restored',
      flag: 'ending_meridian_restored',
      title: 'Meridian Restored',
      summary: 'The lens is set true and every tide table agrees with the water.'
    },
    {
      label: 'ending_silent_observatory',
      flag: 'ending_silent_observatory',
      title: 'Silent Observatory',
      summary: 'The lens stays dark. The harbor learns to read the water instead.'
    },
    {
      label: 'ending_tidal_accord',
      flag: 'ending_tidal_accord',
      title: 'Tidal Accord',
      summary: 'The harbor and the guild calibrate the lens together, a little off true.'
    },
    {
      label: 'ending_glass_fracture',
      flag: 'ending_glass_fracture',
      title: 'Glass Fracture',
      summary: 'A rushed line, a high note, and a split in the century.'
    }
  ];

  var SCENE_TONES = {
    harbor: 'day',
    archive: 'night',
    workshop: 'dusk',
    storm: 'storm',
    lens: 'night',
    dawn: 'dawn'
  };

  function createApp(doc, win) {
    doc = doc || (typeof document !== 'undefined' ? document : null);
    win = win || (typeof window !== 'undefined' ? window : root);
    if (!doc || !Engine) return null;

    var state = {
      canonicalSource: typeof win.GLASS_MERIDIAN_SCRIPT === 'string' ? win.GLASS_MERIDIAN_SCRIPT : '',
      activeSource: '',
      program: null,
      analysis: null,
      inspectorAudit: null,
      runtime: null,
      screen: 'menu',
      slotMode: 'save',
      autoMode: false,
      skipMode: false,
      shiftHeld: false,
      mapOpen: false,
      typingTimer: null,
      autoTimer: null,
      skipTimer: null,
      typingFullText: '',
      typingIndex: 0,
      isTyping: false,
      currentBg: null,
      settings: {
        cps: 45,
        showLocked: true,
        parallax: true,
        hotkeys: true
      },
      persistent: {
        ending_meridian_restored: false,
        ending_silent_observatory: false,
        ending_tidal_accord: false,
        ending_glass_fracture: false
      },
      seen: {},
      slots: [null, null, null, null, null, null],
      lab: {
        report: null,
        selEnding: null,
        selPivot: null,
        view: null,
        tests: null,
        replayTimer: null,
        replayAdvancing: false,
        replaySteps: null,
        replayIndex: 0
      }
    };

    function byId(id) {
      return doc.getElementById(id);
    }

    /* One corrupt key must not discard the rest of the stored progress,
       so every key parses inside its own try/catch. */
    function readStoredJson(st, key) {
      try {
        var raw = st.getItem(key);
        return raw ? JSON.parse(raw) : null;
      } catch (e) {
        return null;
      }
    }

    function loadStorage() {
      var st;
      try {
        st = win.localStorage;
      } catch (e) {
        st = null;
      }
      if (!st) return;
      var pObj = readStoredJson(st, STORAGE_PREFIX + 'persistent');
      if (pObj && typeof pObj === 'object' && !Array.isArray(pObj)) {
        Object.keys(pObj).forEach(function (k) {
          state.persistent[k] = pObj[k];
        });
      }
      var sObj = readStoredJson(st, STORAGE_PREFIX + 'seen');
      if (sObj && typeof sObj === 'object' && !Array.isArray(sObj)) state.seen = sObj;
      var cfg = readStoredJson(st, STORAGE_PREFIX + 'settings');
      if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
        if (typeof cfg.cps === 'number') state.settings.cps = cfg.cps;
        if (typeof cfg.showLocked === 'boolean') state.settings.showLocked = cfg.showLocked;
        if (typeof cfg.parallax === 'boolean') state.settings.parallax = cfg.parallax;
        if (typeof cfg.hotkeys === 'boolean') state.settings.hotkeys = cfg.hotkeys;
      }
      var arr = readStoredJson(st, STORAGE_PREFIX + 'slots');
      if (Array.isArray(arr)) {
        for (var i = 0; i < SLOT_COUNT; i++) {
          state.slots[i] = arr[i] || null;
        }
      }
    }

    function saveStorage() {
      try {
        var st = win.localStorage;
        if (!st) return;
        st.setItem(STORAGE_PREFIX + 'persistent', JSON.stringify(state.persistent));
        st.setItem(STORAGE_PREFIX + 'seen', JSON.stringify(state.seen));
        st.setItem(STORAGE_PREFIX + 'settings', JSON.stringify(state.settings));
        st.setItem(STORAGE_PREFIX + 'slots', JSON.stringify(state.slots));
      } catch (e) {
        /* ignore quota errors */
      }
    }

    function wipeAllProgress() {
      state.persistent = {
        ending_meridian_restored: false,
        ending_silent_observatory: false,
        ending_tidal_accord: false,
        ending_glass_fracture: false
      };
      state.seen = {};
      state.slots = [null, null, null, null, null, null];
      if (state.runtime) {
        state.runtime.seen = {};
        state.runtime.st.persistent = Object.assign({}, state.persistent);
      }
      saveStorage();
      updateMenuHints();
      renderGallery();
      renderSlotsDialog();
    }

    function syncFromRuntimePersistent() {
      if (!state.runtime) return;
      var rp = state.runtime.st.persistent || {};
      Object.keys(rp).forEach(function (k) {
        if (rp[k]) state.persistent[k] = rp[k];
      });
      var rSeen = state.runtime.seen || {};
      Object.keys(rSeen).forEach(function (k) {
        if (rSeen[k]) state.seen[k] = true;
      });
      saveStorage();
    }

    function countEndingsFound() {
      var n = 0;
      ENDING_CATALOG.forEach(function (e) {
        if (state.persistent[e.flag]) n++;
      });
      return n;
    }

    function countSavedSlots() {
      var n = 0;
      for (var i = 0; i < state.slots.length; i++) {
        if (state.slots[i]) n++;
      }
      return n;
    }

    function updateMenuHints() {
      var found = countEndingsFound();
      var saved = countSavedSlots();
      var galHint = byId('gallery-hint');
      if (galHint) galHint.textContent = found + ' of 4 found';
      var galCount = byId('gallery-count');
      if (galCount) galCount.textContent = found + ' of 4 found';
      var contHint = byId('continue-hint');
      if (contHint) {
        contHint.textContent = saved === 0 ? 'no saves yet' : saved === 1 ? '1 slot saved' : saved + ' slots saved';
      }
    }

    function setJudgeDemoText(id, value) {
      var el = byId(id);
      if (el) el.textContent = value;
    }

    function setJudgeDemoState(stateName) {
      var card = byId('judge-demo-card');
      if (card) card.setAttribute('data-state', stateName);
    }

    function renderJudgeDemoEndings(rep) {
      var list = byId('judge-demo-endings');
      if (!list) return;
      list.innerHTML = '';
      rep.endings.forEach(function (ending) {
        var item = doc.createElement('li');
        item.className = ending.reachable ? 'ok' : 'bad';
        item.textContent = ending.title + ': ' + (ending.reachable ? 'reachable' : 'unreachable');
        list.appendChild(item);
      });
    }

    function runJudgeDemo() {
      var button = byId('judge-demo-run');
      if (button) button.disabled = true;
      setJudgeDemoState('running');
      setJudgeDemoText('judge-demo-state', 'Running live proof');
      setJudgeDemoText('judge-demo-headline', 'Auditing the real story graph');
      setJudgeDemoText('judge-demo-detail', 'The browser parser and DAG reachability lab are checking endings, paths, deadlocks, and proof integrity.');
      try {
        if (!Lab) throw new Error('reachability lab did not load');
        var source = state.canonicalSource || state.activeSource || '';
        if (!source) throw new Error('story script is still loading');
        var rep = Lab.analyzeStory(source);
        if (!rep || !rep.proof || !rep.proof.payload) throw new Error('proof payload was not produced');
        state.lab.report = rep;
        var reachable = rep.endings.filter(function (ending) { return ending.reachable; }).length;
        var verified = Lab.verifyProof(rep.proof);
        var totals = rep.proof.payload.totals;
        var passed = rep.ok && reachable === rep.endings.length && totals.deadEnds === 0 && verified.ok && !totals.truncated;
        setJudgeDemoState(passed ? 'pass' : 'attention');
        setJudgeDemoText('judge-demo-state', passed ? 'Proof passed' : 'Proof needs review');
        setJudgeDemoText('judge-demo-headline', reachable + ' of ' + rep.endings.length + ' endings reachable | ' + totals.deadEnds + ' deadlocks');
        setJudgeDemoText('judge-demo-detail', totals.playthroughs + ' playthroughs enumerated across ' + totals.labelCount + ' labels and ' + totals.edgeCount + ' graph edges; sha-256 verification ' + (verified.ok ? 'passed' : 'failed') + '.');
        setJudgeDemoText('judge-demo-digest', rep.proof.digest);
        renderJudgeDemoEndings(rep);
      } catch (err) {
        setJudgeDemoState('error');
        setJudgeDemoText('judge-demo-state', 'Demo error');
        setJudgeDemoText('judge-demo-headline', 'The proof could not finish');
        setJudgeDemoText('judge-demo-detail', err && err.message ? err.message : String(err));
        setJudgeDemoText('judge-demo-digest', 'sha-256 unavailable');
      } finally {
        if (button) button.disabled = false;
      }
    }

    function showScreen(name) {
      stopAutoAndSkip();
      stopTypewriter(true);
      stopLabReplay();
      state.screen = name;
      if (doc.body) doc.body.setAttribute('data-screen', name);
      var map = {
        menu: byId('screen-menu'),
        play: byId('screen-play'),
        gallery: byId('screen-gallery'),
        inspector: byId('screen-inspector'),
        lab: byId('screen-lab')
      };
      Object.keys(map).forEach(function (k) {
        if (map[k]) map[k].hidden = k !== name;
      });
      if (name === 'menu') {
        updateMenuHints();
      } else if (name === 'gallery') {
        updateMenuHints();
        renderGallery();
      } else if (name === 'inspector') {
        var editor = byId('src-editor');
        if (editor && !editor.value) {
          editor.value = state.activeSource || state.canonicalSource;
        }
        runInspectorAudit();
      } else if (name === 'lab') {
        renderLab();
      }
    }

    function compileSource(src) {
      state.activeSource = src;
      var res = Engine.auditScript(src);
      state.program = res.program;
      state.analysis = res.analysis;
      return res;
    }

    function showMenuError(message) {
      var el = byId('menu-error');
      if (!el) return;
      el.textContent = message;
      el.hidden = false;
    }

    function clearMenuError() {
      var el = byId('menu-error');
      if (el) {
        el.hidden = true;
        el.textContent = '';
      }
    }

    function startNewGame(customSource) {
      if (typeof customSource === 'string') {
        compileSource(customSource);
      } else if (!state.program) {
        compileSource(state.canonicalSource);
      }
      if (!state.program || !state.program.labels || !state.program.labels.start) {
        showMenuError('The story script did not load, so a new expedition cannot start. If you opened this file directly, keep assets/script-bundle.js beside index.html or serve the folder over HTTP.');
        return;
      }
      try {
        state.runtime = Engine.createStoryRuntime(state.program, {
          persistent: state.persistent,
          seen: state.seen
        });
      } catch (err) {
        showMenuError('The story could not start: ' + (err && err.message ? err.message : err));
        return;
      }
      clearMenuError();
      state.currentBg = null;
      var bgWrap = byId('stage-bg');
      var spWrap = byId('stage-sprites');
      if (bgWrap) bgWrap.innerHTML = '';
      if (spWrap) spWrap.innerHTML = '';
      showScreen('play');
      var ev = Engine.advanceStory(state.runtime);
      renderPlayEvent(ev);
    }

    function normalizeAssetPath(relPath) {
      if (typeof relPath !== 'string' || relPath.length === 0) return '';
      /* Script-defined art must stay inside the same-origin game directory.
         External URLs beaconed pasted scripts out before; traversal and
         percent-encoded dot segments can otherwise escape that directory. */
      if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:)?\/\//.test(relPath) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(relPath)) {
        return '';
      }
      if (relPath.indexOf('%') !== -1 || relPath.indexOf('\\') !== -1 || /[\u0000-\u001f\u007f]/.test(relPath)) {
        return '';
      }
      if (relPath.charAt(0) === '/') return '';
      var rel = relPath.indexOf('game/') === 0 ? relPath.slice('game/'.length) : relPath;
      var parts = rel.split('/');
      var safe = [];
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i];
        if (part === '' || part === '.') continue;
        if (part === '..') return '';
        safe.push(part);
      }
      return safe.length ? 'game/' + safe.join('/') : '';
    }

    function sceneKeyFromBg(bgName) {
      if (!bgName) return '';
      return bgName.replace(/^bg\s+/, '').trim();
    }

    function renderStage(stageData) {
      if (!stageData) return;
      var stageEl = byId('stage');
      var bgEl = byId('stage-bg');
      var spEl = byId('stage-sprites');
      var fadeEl = byId('stage-fade');
      if (!stageEl || !bgEl || !spEl) return;

      var sceneKey = sceneKeyFromBg(stageData.bg);
      stageEl.setAttribute('data-scene', sceneKey);
      stageEl.setAttribute('data-tone', SCENE_TONES[sceneKey] || 'day');

      if (stageData.transition === 'fade' && fadeEl) {
        fadeEl.classList.add('is-on');
        setTimeout(function () {
          fadeEl.classList.remove('is-on');
        }, 320);
      }

      var bgImgDef = stageData.bg && state.program && state.program.images[stageData.bg];
      var bgLayer = bgImgDef && bgImgDef.layers && bgImgDef.layers[0]
        ? normalizeAssetPath(bgImgDef.layers[0])
        : (sceneKey ? 'game/images/bg_' + sceneKey + '.svg' : '');

      if (bgLayer && state.currentBg !== bgLayer) {
        state.currentBg = bgLayer;
        bgEl.innerHTML = '';
        var img = doc.createElement('img');
        img.src = bgLayer;
        img.alt = '';
        img.width = 1920;
        img.height = 1080;
        bgEl.appendChild(img);
      } else if (!bgLayer) {
        state.currentBg = null;
        bgEl.innerHTML = '';
      }

      spEl.innerHTML = '';
      (stageData.sprites || []).forEach(function (sp) {
        var actor = doc.createElement('div');
        actor.className = 'actor';
        actor.setAttribute('data-tag', sp.tag);
        actor.setAttribute('data-name', sp.name);
        actor.setAttribute('data-at', sp.at || 'center');
        var layers = sp.layers && sp.layers.length > 0 ? sp.layers : [];
        layers.forEach(function (layerPath) {
          var safeLayer = normalizeAssetPath(layerPath);
          if (!safeLayer) return;
          var lImg = doc.createElement('img');
          lImg.src = safeLayer;
          lImg.alt = '';
          lImg.width = 520;
          lImg.height = 900;
          actor.appendChild(lImg);
        });
        spEl.appendChild(actor);
      });
    }

    function stopTypewriter(finishImmediately) {
      if (state.typingTimer) {
        clearInterval(state.typingTimer);
        state.typingTimer = null;
      }
      if (finishImmediately && state.isTyping) {
        var textEl = byId('dialogue-text');
        if (textEl) textEl.textContent = state.typingFullText;
      }
      state.isTyping = false;
    }

    function startTypewriter(text, onDone) {
      stopTypewriter(false);
      var textEl = byId('dialogue-text');
      var liveEl = byId('dialogue-live');
      if (liveEl) liveEl.textContent = text;
      if (!textEl) return;

      state.typingFullText = text;
      var cps = Number(state.settings.cps) || 0;
      if (cps <= 0 || cps >= 120 || state.skipMode) {
        textEl.textContent = text;
        state.isTyping = false;
        if (onDone) onDone();
        return;
      }

      state.isTyping = true;
      state.typingIndex = 0;
      textEl.textContent = '';
      var intervalMs = Math.max(8, Math.round(1000 / cps));
      state.typingTimer = setInterval(function () {
        state.typingIndex += 1;
        if (state.typingIndex >= state.typingFullText.length) {
          textEl.textContent = state.typingFullText;
          stopTypewriter(false);
          if (onDone) onDone();
        } else {
          textEl.textContent = state.typingFullText.slice(0, state.typingIndex);
        }
      }, intervalMs);
    }

    function renderPlayEvent(ev) {
      if (!ev) return;
      syncFromRuntimePersistent();
      renderStage(ev.stage);

      var dlgBox = byId('dialogue');
      var speakerEl = byId('speaker');
      var textEl = byId('dialogue-text');
      var liveEl = byId('dialogue-live');
      var cueEl = byId('advance-cue');
      var choicesEl = byId('choices');
      var endcardEl = byId('endcard');

      if (ev.type === 'say') {
        if (endcardEl) endcardEl.hidden = true;
        if (choicesEl) {
          choicesEl.hidden = true;
          choicesEl.innerHTML = '';
        }
        if (dlgBox) dlgBox.removeAttribute('data-mode');
        if (speakerEl) {
          if (ev.who) {
            speakerEl.hidden = false;
            speakerEl.textContent = ev.who;
            speakerEl.setAttribute('data-speaker', ev.speaker || '');
            if (ev.color) {
              speakerEl.style.setProperty('--speaker-color', ev.color);
              speakerEl.setAttribute('data-tinted', 'yes');
            } else {
              speakerEl.style.setProperty('--speaker-color', '');
              speakerEl.removeAttribute('data-tinted');
            }
          } else {
            speakerEl.hidden = true;
            speakerEl.textContent = '';
            speakerEl.removeAttribute('data-speaker');
            speakerEl.style.setProperty('--speaker-color', '');
            speakerEl.removeAttribute('data-tinted');
          }
        }
        if (textEl) {
          if (ev.who) textEl.removeAttribute('data-narration');
          else textEl.setAttribute('data-narration', 'yes');
        }
        if (cueEl) cueEl.hidden = false;

        startTypewriter(ev.text, function () {
          scheduleAutoOrSkip();
        });
        if (!state.isTyping) {
          scheduleAutoOrSkip();
        }
      } else if (ev.type === 'menu') {
        stopAutoAndSkip();
        if (endcardEl) endcardEl.hidden = true;
        if (cueEl) cueEl.hidden = true;
        if (ev.caption) {
          if (dlgBox) dlgBox.removeAttribute('data-mode');
          if (speakerEl) {
            speakerEl.hidden = true;
            speakerEl.textContent = '';
          }
          if (textEl) {
            textEl.setAttribute('data-narration', 'yes');
            textEl.textContent = ev.caption;
          }
          if (liveEl) liveEl.textContent = ev.caption;
        } else if (dlgBox) {
          dlgBox.setAttribute('data-mode', 'idle');
        }
        renderChoices(ev);
      } else if (ev.type === 'end') {
        stopAutoAndSkip();
        if (choicesEl) {
          choicesEl.hidden = true;
          choicesEl.innerHTML = '';
        }
        if (cueEl) cueEl.hidden = true;
        renderEndcard(ev);
      } else if (ev.type === 'error') {
        stopAutoAndSkip();
        if (choicesEl) choicesEl.hidden = true;
        if (cueEl) cueEl.hidden = true;
        if (speakerEl) {
          speakerEl.hidden = false;
          speakerEl.textContent = 'Script error';
        }
        if (textEl) textEl.textContent = ev.message;
      }

      if (state.mapOpen) {
        renderMapDrawer();
      }
      updateMenuHints();
    }

    function renderChoices(ev) {
      var choicesEl = byId('choices');
      if (!choicesEl) return;
      choicesEl.innerHTML = '';
      choicesEl.hidden = false;

      var combined = [];
      (ev.choices || []).forEach(function (c) {
        combined.push({ index: c.index, text: c.text, locked: false, guard: null });
      });
      if (state.settings.showLocked && Array.isArray(ev.locked)) {
        ev.locked.forEach(function (l) {
          combined.push({ index: l.index, text: l.text, locked: true, guard: l.guard });
        });
      }
      combined.sort(function (a, b) { return a.index - b.index; });

      var unlockedNumber = 0;
      combined.forEach(function (item) {
        var btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'choice';
        var keySpan = doc.createElement('span');
        keySpan.className = 'choice-key';
        var bodySpan = doc.createElement('span');
        bodySpan.textContent = item.text;

        if (item.locked) {
          btn.setAttribute('data-locked', 'yes');
          btn.disabled = true;
          keySpan.textContent = '--';
          if (item.guard) {
            var lockNote = doc.createElement('span');
            lockNote.className = 'choice-lock';
            lockNote.textContent = 'Requires: ' + item.guard;
            bodySpan.appendChild(lockNote);
          }
        } else {
          unlockedNumber += 1;
          var num = unlockedNumber;
          keySpan.textContent = '0' + num;
          btn.setAttribute('data-choice-index', String(item.index));
          btn.setAttribute('data-hotkey', String(num));
          btn.addEventListener('click', function () {
            pickChoice(item.index);
          });
        }
        btn.appendChild(keySpan);
        btn.appendChild(bodySpan);
        choicesEl.appendChild(btn);
      });
    }

    function renderEndcard(ev) {
      var endcardEl = byId('endcard');
      var countEl = byId('endcard-count');
      var titleEl = byId('endcard-title');
      var stateEl = byId('endcard-state');
      if (!endcardEl) return;

      var found = countEndingsFound();
      var endingTitle = ev.ending ? ev.ending.title : 'Expedition Complete';
      if (countEl) countEl.textContent = 'Endings discovered: ' + found + ' of 4';
      if (titleEl) titleEl.textContent = endingTitle;
      if (stateEl && state.runtime) {
        var v = state.runtime.st.vars || {};
        var parts = [
          'trust_score: ' + (v.trust_score !== undefined ? v.trust_score : 0),
          'calibration_drift: ' + (v.calibration_drift !== undefined ? v.calibration_drift : 0),
          'lens_unlocked: ' + (v.lens_unlocked ? 'True' : 'False')
        ];
        stateEl.textContent = parts.join(' | ');
      }
      endcardEl.hidden = false;
    }

    function handleAdvance() {
      if (!state.lab.replayAdvancing) stopLabReplay();
      if (!state.runtime || state.screen !== 'play') return;
      if (doc.querySelector && doc.querySelector('dialog[open]')) return;
      if (state.isTyping) {
        stopTypewriter(true);
        scheduleAutoOrSkip();
        return;
      }
      var cur = state.runtime.current;
      if (!cur || cur.type === 'menu' || cur.type === 'end' || cur.type === 'error') return;
      var ev = Engine.advanceStory(state.runtime);
      renderPlayEvent(ev);
    }

    function pickChoice(choiceIndex) {
      if (!state.lab.replayAdvancing) stopLabReplay();
      if (!state.runtime || !state.runtime.current || state.runtime.current.type !== 'menu') return;
      var ev = Engine.chooseMenuOption(state.runtime, choiceIndex);
      renderPlayEvent(ev);
    }

    function handleRollback() {
      if (!state.runtime || state.screen !== 'play') return;
      stopAutoAndSkip();
      stopTypewriter(false);
      var ev = Engine.rollbackStory(state.runtime);
      if (ev) renderPlayEvent(ev);
    }

    function clearTimers() {
      if (state.autoTimer) {
        clearTimeout(state.autoTimer);
        state.autoTimer = null;
      }
      if (state.skipTimer) {
        clearTimeout(state.skipTimer);
        state.skipTimer = null;
      }
    }

    function updateDockToggleButtons() {
      var autoBtn = doc.querySelector('.dock-btn[data-act="auto"]');
      var skipBtn = doc.querySelector('.dock-btn[data-act="skip"]');
      var mapBtn = doc.querySelector('.dock-btn[data-act="map"]');
      var skipLabel = byId('skip-label');
      if (autoBtn) autoBtn.setAttribute('aria-pressed', state.autoMode ? 'true' : 'false');
      if (skipBtn) skipBtn.setAttribute('aria-pressed', state.skipMode ? 'true' : 'false');
      if (mapBtn) mapBtn.setAttribute('aria-pressed', state.mapOpen ? 'true' : 'false');
      if (skipLabel) skipLabel.textContent = state.shiftHeld ? 'Skip all' : 'Skip seen';
    }

    function stopAutoAndSkip() {
      state.autoMode = false;
      state.skipMode = false;
      clearTimers();
      updateDockToggleButtons();
    }

    function toggleAuto() {
      state.autoMode = !state.autoMode;
      if (state.autoMode) state.skipMode = false;
      clearTimers();
      updateDockToggleButtons();
      if (state.autoMode && !state.isTyping) scheduleAutoOrSkip();
    }

    function toggleSkip() {
      state.skipMode = !state.skipMode;
      if (state.skipMode) state.autoMode = false;
      clearTimers();
      updateDockToggleButtons();
      if (state.skipMode) {
        if (state.isTyping) stopTypewriter(true);
        scheduleAutoOrSkip();
      }
    }

    function scheduleAutoOrSkip() {
      clearTimers();
      if (!state.runtime || state.screen !== 'play') return;
      if (doc.querySelector && doc.querySelector('dialog[open]')) return;
      var cur = state.runtime.current;
      if (!cur || cur.type !== 'say') return;

      if (state.skipMode) {
        var canSkip = Boolean(cur.seen || state.shiftHeld);
        if (!canSkip) {
          state.skipMode = false;
          updateDockToggleButtons();
          return;
        }
        state.skipTimer = setTimeout(function () {
          handleAdvance();
        }, 70);
      } else if (state.autoMode) {
        var delay = Math.max(900, Math.min(3400, (cur.text ? cur.text.length : 20) * 38));
        state.autoTimer = setTimeout(function () {
          handleAdvance();
        }, delay);
      }
    }

    function toggleMapDrawer(force) {
      var drawer = byId('map-drawer');
      if (!drawer) return;
      state.mapOpen = typeof force === 'boolean' ? force : !state.mapOpen;
      drawer.hidden = !state.mapOpen;
      updateDockToggleButtons();
      if (state.mapOpen) renderMapDrawer();
    }

    function renderGauges() {
      var gaugesEl = byId('gauges');
      if (!gaugesEl) return;
      gaugesEl.innerHTML = '';
      var vars = (state.runtime && state.runtime.st && state.runtime.st.vars) || {};
      var trust = Number(vars.trust_score) || 0;
      var drift = Number(vars.calibration_drift) || 0;
      var unlocked = Boolean(vars.lens_unlocked);

      var items = [
        { label: 'trust_score', value: String(trust), pct: Math.min(100, Math.max(0, (trust / 4) * 100)), kind: 'trust' },
        { label: 'calibration_drift', value: String(drift), pct: Math.min(100, Math.max(0, (drift / 4) * 100)), kind: 'drift' },
        { label: 'lens_unlocked', value: unlocked ? 'True' : 'False', pct: unlocked ? 100 : 0, kind: 'lens' }
      ];

      items.forEach(function (g) {
        var wrap = doc.createElement('div');
        wrap.className = 'gauge';
        wrap.setAttribute('data-kind', g.kind);
        var dt = doc.createElement('dt');
        dt.textContent = g.label;
        var dd = doc.createElement('dd');
        dd.textContent = g.value;
        var bar = doc.createElement('div');
        bar.className = 'gauge-bar';
        var fill = doc.createElement('span');
        fill.className = 'gauge-fill';
        fill.style.setProperty('--fill', String(Math.round(g.pct)));
        bar.appendChild(fill);
        wrap.appendChild(dt);
        wrap.appendChild(dd);
        wrap.appendChild(bar);
        gaugesEl.appendChild(wrap);
      });
    }

    function renderLegend() {
      var legendEl = byId('legend');
      if (!legendEl || legendEl.children.length > 0) return;
      var entries = [
        { kind: 'current', text: 'Current label' },
        { kind: 'visited', text: 'Visited' },
        { kind: 'open', text: 'Unvisited' },
        { kind: 'ending', text: 'Ending' },
        { kind: 'locked', text: 'Guard false' }
      ];
      entries.forEach(function (item) {
        var li = doc.createElement('li');
        var sw = doc.createElement('span');
        sw.className = 'swatch';
        sw.setAttribute('data-kind', item.kind);
        var txt = doc.createElement('span');
        txt.textContent = item.text;
        li.appendChild(sw);
        li.appendChild(txt);
        legendEl.appendChild(li);
      });
    }

    function buildDagSvg(analysis, rt) {
      var layout = Engine.layoutNarrativeGraph(analysis);
      var svg = doc.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('class', 'dag');
      svg.setAttribute('viewBox', '0 0 ' + layout.width + ' ' + layout.height);
      svg.setAttribute('width', String(layout.width));
      svg.setAttribute('height', String(layout.height));

      var visited = (rt && rt.visited) || {};
      var currentLabel = (rt && rt.current && rt.current.label) || (rt && rt.st && rt.st.pc.label) || '';
      var taken = rt ? Engine.trailEdges(rt.trail || []) : {};
      var liveVars = (rt && rt.st && rt.st.vars) || {};
      var livePers = (rt && rt.st && rt.st.persistent) || state.persistent;
      var placedLabels = [];

      layout.edges.forEach(function (edge) {
        var path = doc.createElementNS(SVG_NS, 'path');
        path.setAttribute('class', 'edge');
        path.setAttribute('d', edge.d);
        path.setAttribute('data-from', edge.from);
        path.setAttribute('data-to', edge.to);
        path.setAttribute('data-type', edge.type);

        if (taken[edge.from + '>' + edge.to]) {
          path.setAttribute('data-taken', 'yes');
        }
        if (rt && edge.guardList && edge.guardList.length > 0) {
          var pass = Engine.evaluateGuards(edge.guardList, liveVars, livePers);
          if (pass === false) path.setAttribute('data-locked', 'yes');
        }
        svg.appendChild(path);

        if (edge.when) {
          var shown = edge.when.length > 26 ? edge.when.slice(0, 24) + '..' : edge.when;
          var lw = shown.length * 5.8 + 8;
          var lx = Math.round(edge.labelX);
          var ly = Math.round(edge.labelY - 4);
          /* Guard labels from neighbouring edges often land on the same spot, so
             push a label up in steps until it no longer overlaps one already placed. */
          for (var tries = 0; tries < 6; tries++) {
            var clash = placedLabels.some(function (o) {
              return Math.abs(o.x - lx) < (o.w + lw) / 2 && Math.abs(o.y - ly) < 16;
            });
            if (!clash) break;
            ly -= 16;
          }
          placedLabels.push({ x: lx, y: ly, w: lw });
          var lbl = doc.createElementNS(SVG_NS, 'text');
          lbl.setAttribute('class', 'edge-label');
          lbl.setAttribute('x', String(lx));
          lbl.setAttribute('y', String(ly));
          lbl.setAttribute('text-anchor', 'middle');
          lbl.textContent = shown;
          var tip = doc.createElementNS(SVG_NS, 'title');
          tip.textContent = 'Only when ' + edge.when + ' (' + edge.from + ' to ' + edge.to + ')';
          lbl.appendChild(tip);
          svg.appendChild(lbl);
        }
      });

      layout.nodes.forEach(function (nd) {
        var g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'node');
        g.setAttribute('data-name', nd.name);
        g.setAttribute('data-kind', nd.kind);
        g.setAttribute('data-reachable', nd.reachable ? 'yes' : 'no');
        var nodeState = nd.name === currentLabel ? 'current' : visited[nd.name] ? 'visited' : 'open';
        g.setAttribute('data-state', nodeState);

        var rect = doc.createElementNS(SVG_NS, 'rect');
        rect.setAttribute('x', String(nd.x));
        rect.setAttribute('y', String(nd.y));
        rect.setAttribute('width', String(nd.w));
        rect.setAttribute('height', String(nd.h));
        g.appendChild(rect);

        var text = doc.createElementNS(SVG_NS, 'text');
        text.setAttribute('x', String(nd.x + nd.w / 2));
        text.setAttribute('y', String(nd.y + nd.h / 2 + 4));
        text.setAttribute('text-anchor', 'middle');
        var labelText = nd.kind === 'ending' ? nd.title : nd.name;
        text.textContent = labelText.length > 22 ? labelText.slice(0, 20) + '..' : labelText;
        g.appendChild(text);

        svg.appendChild(g);
      });

      return svg;
    }

    function renderMapDrawer() {
      if (!state.analysis) return;
      renderGauges();
      renderLegend();
      var scrollEl = byId('map-scroll');
      if (!scrollEl) return;
      scrollEl.innerHTML = '';
      var mapSvg = buildDagSvg(state.analysis, state.runtime);
      scrollEl.appendChild(mapSvg);
      centerOnNode(scrollEl, mapSvg.querySelector ? mapSvg.querySelector('.node[data-state="current"] rect') : null);
    }

    /* Scroll a graph container so a node (or, with none, the middle of the graph) sits in view. */
    function centerOnNode(scrollEl, rect) {
      if (!scrollEl || scrollEl.clientWidth === undefined) return;
      var x = rect ? Number(rect.getAttribute('x')) + Number(rect.getAttribute('width')) / 2 : scrollEl.scrollWidth / 2;
      var y = rect ? Number(rect.getAttribute('y')) + Number(rect.getAttribute('height')) / 2 : 0;
      scrollEl.scrollLeft = Math.max(0, x - scrollEl.clientWidth / 2);
      if (rect) scrollEl.scrollTop = Math.max(0, y - scrollEl.clientHeight / 2);
    }

    function setGraphZoom(mode) {
      var scrollEl = byId('graph-scroll');
      if (!scrollEl) return;
      scrollEl.setAttribute('data-zoom', mode);
      doc.querySelectorAll('[data-zoom-set]').forEach(function (b) {
        b.setAttribute('aria-pressed', b.getAttribute('data-zoom-set') === mode ? 'true' : 'false');
      });
      if (mode === 'actual') centerOnNode(scrollEl, null);
    }

    function openDialog(dlg) {
      if (!dlg) return;
      stopAutoAndSkip();
      if (typeof dlg.showModal === 'function') {
        try {
          if (!dlg.open) dlg.showModal();
          return;
        } catch (e) {
          /* fallback below */
        }
      }
      dlg.setAttribute('open', '');
    }

    function closeDialog(dlg) {
      if (!dlg) return;
      if (typeof dlg.close === 'function' && dlg.open) {
        try {
          dlg.close();
          return;
        } catch (e) {
          /* fallback below */
        }
      }
      dlg.removeAttribute('open');
    }

    function openHistoryDialog() {
      var backlogEl = byId('backlog');
      var dlg = byId('dlg-history');
      if (!backlogEl || !dlg) return;
      backlogEl.innerHTML = '';
      var hist = (state.runtime && state.runtime.history) || [];
      if (hist.length === 0) {
        var emptyLi = doc.createElement('li');
        emptyLi.className = 'log-entry';
        emptyLi.textContent = 'No dialogue recorded yet.';
        backlogEl.appendChild(emptyLi);
      } else {
        hist.forEach(function (item) {
          var li = doc.createElement('li');
          li.className = 'log-entry';
          li.setAttribute('data-kind', item.kind);
          if (item.kind === 'choice') {
            li.textContent = 'Chose: ' + item.text;
          } else {
            if (item.who) {
              var whoSpan = doc.createElement('span');
              whoSpan.className = 'log-who';
              whoSpan.textContent = item.who;
              li.appendChild(whoSpan);
            }
            var txtNode = doc.createTextNode(item.text);
            li.appendChild(txtNode);
          }
          backlogEl.appendChild(li);
        });
      }
      openDialog(dlg);
      backlogEl.scrollTop = backlogEl.scrollHeight;
    }

    function renderSlotsDialog() {
      var slotsEl = byId('slots');
      var titleEl = byId('dlg-slots-title');
      var noteEl = byId('slots-note');
      if (!slotsEl) return;

      if (titleEl) {
        titleEl.textContent = state.slotMode === 'save' ? 'Save to a slot' : 'Load a slot';
      }
      if (noteEl) {
        noteEl.textContent = state.slotMode === 'save'
          ? 'Pick any slot to store your current checkpoint in this browser.'
          : 'Pick a saved slot to resume from that checkpoint.';
      }

      slotsEl.innerHTML = '';
      for (var i = 0; i < SLOT_COUNT; i++) {
        (function (slotIndex) {
          var saved = state.slots[slotIndex];
          var li = doc.createElement('li');
          var btn = doc.createElement('button');
          btn.type = 'button';
          btn.className = 'slot-btn';
          btn.setAttribute('data-slot', String(slotIndex));

          var nameSpan = doc.createElement('span');
          nameSpan.className = 'slot-name';
          nameSpan.textContent = 'Slot 0' + (slotIndex + 1);

          var metaSpan = doc.createElement('span');
          metaSpan.className = 'slot-meta';
          if (saved) {
            var labelText = saved.label || 'start';
            var stampText = (saved.meta && saved.meta.savedAt) || 'saved';
            metaSpan.textContent = labelText + ' | ' + stampText;
          } else {
            metaSpan.textContent = 'Empty slot';
          }

          if (state.slotMode === 'load' && !saved) {
            btn.disabled = true;
          }
          if (state.slotMode === 'save' && (!state.runtime || state.runtime.checkpoints.length === 0)) {
            btn.disabled = true;
          }

          btn.addEventListener('click', function () {
            if (state.slotMode === 'save') {
              if (!state.runtime) return;
              var now = new Date();
              var stamp = now.toISOString().slice(0, 16).replace('T', ' ');
              var data = Engine.serializeSaveSlot(state.runtime, {
                savedAt: stamp,
                slot: slotIndex + 1
              });
              state.slots[slotIndex] = data;
              saveStorage();
              updateMenuHints();
              renderSlotsDialog();
              closeDialog(byId('dlg-slots'));
            } else if (saved) {
              try {
                if (!state.program) compileSource(state.canonicalSource);
                state.runtime = Engine.restoreSaveSlot(state.program, saved, { seen: state.seen });
              } catch (err) {
                if (noteEl) {
                  noteEl.textContent = 'Could not load this slot: ' + (err && err.message ? err.message : err);
                }
                return;
              }
              state.currentBg = null;
              closeDialog(byId('dlg-slots'));
              showScreen('play');
              renderPlayEvent(state.runtime.current);
            }
          });

          btn.appendChild(nameSpan);
          btn.appendChild(metaSpan);
          li.appendChild(btn);
          slotsEl.appendChild(li);
        })(i);
      }
    }

    function openSlotsDialog(mode) {
      state.slotMode = mode === 'load' ? 'load' : 'save';
      renderSlotsDialog();
      openDialog(byId('dlg-slots'));
    }

    function openSettingsDialog() {
      var speedInput = byId('set-speed');
      var speedOut = byId('set-speed-out');
      var lockedCheck = byId('set-locked');
      var parallaxCheck = byId('set-parallax');
      if (speedInput) speedInput.value = String(state.settings.cps);
      if (speedOut) {
        speedOut.textContent = state.settings.cps >= 120 || state.settings.cps <= 0
          ? 'Instant'
          : state.settings.cps + ' characters per second';
      }
      if (lockedCheck) lockedCheck.checked = Boolean(state.settings.showLocked);
      if (parallaxCheck) parallaxCheck.checked = Boolean(state.settings.parallax);
      var hotkeysCheck = byId('set-hotkeys');
      if (hotkeysCheck) hotkeysCheck.checked = Boolean(state.settings.hotkeys);
      openDialog(byId('dlg-settings'));
    }

    function renderGallery() {
      var listEl = byId('ending-list');
      if (!listEl) return;
      if (!state.analysis) compileSource(state.canonicalSource);
      listEl.innerHTML = '';

      var analysisEndings = {};
      (state.analysis.endings || []).forEach(function (e) {
        analysisEndings[e.label] = e;
      });

      ENDING_CATALOG.forEach(function (entry) {
        var found = Boolean(state.persistent[entry.flag]);
        var info = analysisEndings[entry.label];
        var li = doc.createElement('li');
        li.className = 'ending-card';
        li.setAttribute('data-ending', entry.label);
        li.setAttribute('data-found', found ? 'yes' : 'no');

        var content = doc.createElement('div');
        var h3 = doc.createElement('h3');
        h3.className = 'ending-title';
        h3.textContent = found ? entry.title : 'Unfound Ending (' + entry.title + ')';

        var body = doc.createElement('p');
        body.className = 'ending-body';
        body.textContent = found
          ? entry.summary
          : 'Not discovered in a playthrough yet. Below is a verified shortest choice path from the parser.';

        var meta = doc.createElement('p');
        meta.className = 'ending-meta';
        if (info && info.reachable) {
          meta.textContent = 'Label: ' + entry.label + ' | Reachable in ' + info.choiceCount + ' choices';
        } else {
          meta.textContent = 'Label: ' + entry.label;
        }

        content.appendChild(h3);
        content.appendChild(body);
        content.appendChild(meta);

        if (info && Array.isArray(info.shortestChoices) && info.shortestChoices.length > 0) {
          var ol = doc.createElement('ol');
          ol.className = 'route';
          info.shortestChoices.forEach(function (step) {
            var stepLi = doc.createElement('li');
            stepLi.textContent = step.label + ': "' + step.text + '"';
            ol.appendChild(stepLi);
          });
          content.appendChild(ol);
        }

        li.appendChild(content);
        listEl.appendChild(li);
      });
    }

    function runInspectorAudit() {
      var editor = byId('src-editor');
      var src = editor ? editor.value : (state.activeSource || state.canonicalSource);
      var audit = Engine.auditScript(src);
      state.inspectorAudit = audit;
      renderInspectorReport(audit);
      return audit;
    }

    function renderInspectorReport(audit) {
      var verdictEl = byId('verdict');
      var statsEl = byId('stats');
      var issuesEl = byId('issues');
      var graphScroll = byId('graph-scroll');
      var routeList = byId('route-list');
      if (!audit) return;

      var a = audit.analysis;
      var reachableEndings = (a.endings || []).filter(function (e) { return e.reachable; }).length;
      var totalEndings = (a.endings || []).length;

      if (verdictEl) {
        if (audit.ok && reachableEndings === totalEndings) {
          verdictEl.setAttribute('data-state', 'ok');
          verdictEl.textContent = 'Verified: ' + a.stats.labelCount + ' labels, ' + reachableEndings + ' of ' + totalEndings + ' endings reachable, 0 hard errors.';
        } else {
          verdictEl.setAttribute('data-state', 'bad');
          var errCount = (a.issues || []).filter(function (i) { return i.severity === 'error'; }).length;
          verdictEl.textContent = 'Audit failed: ' + errCount + (errCount === 1 ? ' error' : ' errors') + ' detected (' + reachableEndings + ' of ' + totalEndings + ' endings reachable).';
        }
      }

      if (statsEl) {
        statsEl.innerHTML = '';
        var statPairs = [
          ['Labels', a.stats.labelCount],
          ['Reachable', a.stats.reachableCount],
          ['Edges', a.stats.edgeCount],
          ['Menus', a.stats.menuCount],
          ['Choices', a.stats.choiceCount],
          ['States explored', a.stats.statesExplored]
        ];
        statPairs.forEach(function (pair) {
          var div = doc.createElement('div');
          div.className = 'stat';
          var dt = doc.createElement('dt');
          dt.textContent = pair[0];
          var dd = doc.createElement('dd');
          dd.textContent = String(pair[1]);
          div.appendChild(dt);
          div.appendChild(dd);
          statsEl.appendChild(div);
        });
      }

      if (issuesEl) {
        issuesEl.innerHTML = '';
        if (!a.issues || a.issues.length === 0) {
          var clearLi = doc.createElement('li');
          clearLi.className = 'issues-clear';
          clearLi.textContent = 'No syntax errors, unreachable labels, dead ends, or locked endings found.';
          issuesEl.appendChild(clearLi);
        } else {
          a.issues.forEach(function (iss) {
            var li = doc.createElement('li');
            li.className = 'issue';
            li.setAttribute('data-severity', iss.severity);

            var sev = doc.createElement('span');
            sev.className = 'issue-sev';
            sev.textContent = iss.severity + (iss.line ? ' L' + iss.line : '');

            var msg = doc.createElement('p');
            msg.className = 'issue-msg';
            msg.textContent = iss.message;

            li.appendChild(sev);
            li.appendChild(msg);

            if (iss.line) {
              var jumpBtn = doc.createElement('button');
              jumpBtn.type = 'button';
              jumpBtn.className = 'issue-jump';
              jumpBtn.textContent = 'Line ' + iss.line;
              jumpBtn.addEventListener('click', function () {
                jumpEditorToLine(iss.line);
              });
              li.appendChild(jumpBtn);
            }
            issuesEl.appendChild(li);
          });
        }
      }

      if (graphScroll) {
        graphScroll.innerHTML = '';
        graphScroll.appendChild(buildDagSvg(a, null));
      }

      if (routeList) {
        routeList.innerHTML = '';
        (a.endings || []).forEach(function (ending) {
          var li = doc.createElement('li');
          li.className = 'route-item';
          var head = doc.createElement('div');
          head.className = 'route-head';
          var title = doc.createElement('h3');
          title.className = 'route-title';
          title.textContent = ending.title + ' (' + ending.label + ')';
          var count = doc.createElement('span');
          count.className = 'route-count';
          count.textContent = ending.reachable ? ending.choiceCount + ' choices' : 'Unreachable';
          head.appendChild(title);
          head.appendChild(count);
          li.appendChild(head);

          if (ending.reachable && Array.isArray(ending.shortestChoices)) {
            var ol = doc.createElement('ol');
            ol.className = 'route-steps';
            ending.shortestChoices.forEach(function (step) {
              var sLi = doc.createElement('li');
              sLi.textContent = step.label + ': "' + step.text + '"';
              ol.appendChild(sLi);
            });
            li.appendChild(ol);
          } else {
            var fail = doc.createElement('p');
            fail.className = 'route-fail';
            fail.textContent = 'No valid sequence of choices reaches this ending.';
            li.appendChild(fail);
          }
          routeList.appendChild(li);
        });
      }
    }

    function jumpEditorToLine(lineNumber) {
      var editor = byId('src-editor');
      if (!editor) return;
      var lines = editor.value.split('\n');
      var pos = 0;
      for (var i = 0; i < Math.min(lineNumber - 1, lines.length); i++) {
        pos += lines[i].length + 1;
      }
      var lineLen = (lines[lineNumber - 1] || '').length;
      editor.focus();
      if (typeof editor.setSelectionRange === 'function') {
        editor.setSelectionRange(pos, pos + lineLen);
      }
    }

    function switchInspectorTab(tabName) {
      var tabs = ['audit', 'graph', 'endings'];
      tabs.forEach(function (name) {
        var btn = byId('tab-' + name);
        var panel = byId('panel-' + name);
        var active = name === tabName;
        if (btn) {
          btn.setAttribute('aria-selected', active ? 'true' : 'false');
          btn.tabIndex = active ? 0 : -1;
        }
        if (panel) {
          panel.hidden = !active;
        }
      });
      if (tabName === 'graph') {
        var gs = byId('graph-scroll');
        setGraphZoom((gs && gs.getAttribute('data-zoom')) || 'actual');
      }
    }

    function formatAuditPlaintext(audit) {
      if (!audit) return '';
      var a = audit.analysis;
      var lines = [
        'The Glass Meridian: Script & Story Graph Audit Report',
        'Status: ' + (audit.ok ? 'PASS' : 'FAIL'),
        'Labels: ' + a.stats.labelCount + ' (' + a.stats.reachableCount + ' reachable)',
        'Edges: ' + a.stats.edgeCount + ', Menus: ' + a.stats.menuCount + ', Choices: ' + a.stats.choiceCount,
        'States explored: ' + a.stats.statesExplored
      ];
      (a.endings || []).forEach(function (e) {
        lines.push('Ending ' + e.label + ': ' + (e.reachable ? 'reachable in ' + e.choiceCount + ' choices' : 'UNREACHABLE'));
      });
      (a.issues || []).forEach(function (iss) {
        lines.push('[' + iss.severity.toUpperCase() + (iss.line ? ' L' + iss.line : '') + '] ' + iss.message);
      });
      return lines.join('\n');
    }

    /* ---------------------------------------------------------------- */
    /* State-Space & Reachability Lab                                     */
    /* ---------------------------------------------------------------- */

    var LAB_VIEW_PANELS = {
      reach: 'lab-panel-reach',
      phase: 'lab-panel-phase',
      leverage: 'lab-panel-leverage',
      export: 'lab-panel-export',
      tests: 'lab-panel-tests'
    };

    function labSource() {
      return state.activeSource || state.canonicalSource;
    }

    function labEnding(label) {
      var rep = state.lab.report;
      if (!rep) return null;
      for (var i = 0; i < rep.endings.length; i++) {
        if (rep.endings[i].label === label) return rep.endings[i];
      }
      return null;
    }

    function setLabStatus(id, text, kind) {
      var el = byId(id);
      if (!el) return;
      el.textContent = text;
      el.className = 'lab-status' + (kind ? ' ' + kind : '');
    }

    function renderLab() {
      if (!Lab) return;
      var rep = Lab.analyzeStory(labSource());
      state.lab.report = rep;
      var noteEl = byId('lab-note');
      if (noteEl) {
        if (rep && rep.ok) {
          var reached = rep.endings.filter(function (e) { return e.reachable; }).length;
          noteEl.textContent = rep.enumeration.paths.length + ' playthroughs | ' +
            reached + ' of ' + rep.endings.length + ' endings reachable';
        } else {
          noteEl.textContent = 'analysis unavailable' + (rep && rep.error ? ': ' + rep.error : '');
        }
      }
      if (!rep) return;
      if (!labEnding(state.lab.selEnding)) {
        state.lab.selEnding = rep.endings.length ? rep.endings[0].label : null;
      }
      var pivOk = rep.pivots.some(function (p) { return p.key === state.lab.selPivot; });
      if (!pivOk) state.lab.selPivot = rep.pivots.length ? rep.pivots[0].key : null;
      renderLabStats(rep);
      renderLabTable(rep);
      renderLabPhase(rep);
      renderLabLeverage(rep);
      renderLabExport(rep);
      applyLabView(true);
      var labHint = byId('lab-menu-hint');
      if (labHint) {
        var rCount = rep.endings.filter(function (e) { return e.reachable; }).length;
        labHint.textContent = rCount + ' of ' + rep.endings.length + ' endings proved';
      }
    }

    function renderLabStats(rep) {
      var el = byId('lab-stats');
      if (!el) return;
      el.innerHTML = '';
      var t = rep.proof.payload.totals;
      var reachable = rep.endings.filter(function (e) { return e.reachable; }).length;
      var pivotsWithLeverage = rep.pivots.filter(function (p) { return p.pivotalContexts > 0; }).length;
      var pairs = [
        ['Playthroughs', t.playthroughs],
        ['Endings reachable', reachable + ' of ' + rep.endings.length],
        ['Pivotal menus', pivotsWithLeverage + ' of ' + rep.pivots.length],
        ['Choice loops', t.sccCycles],
        ['Dead ends', t.deadEnds],
        ['Unreachable labels', t.unreachableLabels]
      ];
      pairs.forEach(function (pair) {
        var div = doc.createElement('div');
        div.className = 'stat';
        var dt = doc.createElement('dt');
        dt.textContent = pair[0];
        var dd = doc.createElement('dd');
        dd.textContent = String(pair[1]);
        div.appendChild(dt);
        div.appendChild(dd);
        el.appendChild(div);
      });
    }

    function renderLabTable(rep) {
      var tbody = byId('lab-table-body');
      if (!tbody) return;
      tbody.innerHTML = '';
      rep.endings.forEach(function (e) {
        var tr = doc.createElement('tr');
        tr.className = 'lab-row' + (e.label === state.lab.selEnding ? ' sel' : '');
        tr.setAttribute('tabindex', '0');
        tr.setAttribute('data-ending', e.label);
        tr.addEventListener('click', function () { selectLabEnding(e.label); });
        tr.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            selectLabEnding(e.label);
          }
        });
        function td(cls, text) {
          var c = doc.createElement('td');
          if (cls) c.className = cls;
          if (text !== null) c.textContent = text;
          tr.appendChild(c);
          return c;
        }
        td('lab-end-name', e.title);
        var badgeCell = td(null, null);
        var badge = doc.createElement('span');
        badge.className = 'lab-badge ' + (e.reachable ? 'ok' : 'no');
        badge.textContent = e.reachable ? 'reachable' : 'unreachable';
        badgeCell.appendChild(badge);
        td('lab-mono', e.reachable ? String(e.choiceCount) : '-');
        td('lab-mono', String(e.pathCount));
        var shareCell = td(null, null);
        var share = doc.createElement('span');
        share.className = 'lab-share';
        var bar = doc.createElement('span');
        bar.className = 'lab-share-bar';
        var fill = doc.createElement('span');
        fill.className = 'lab-share-fill';
        fill.style.width = Math.max(0, Math.min(100, e.sharePct)) + '%';
        bar.appendChild(fill);
        share.appendChild(bar);
        var pct = doc.createElement('span');
        pct.className = 'lab-mono';
        pct.textContent = e.sharePct.toFixed(1) + '%';
        share.appendChild(pct);
        shareCell.appendChild(share);
        td('lab-mono', e.terminalTrust[0] === null ? '-' : e.terminalTrust[0] + '..' + e.terminalTrust[1]);
        td('lab-mono', e.terminalDrift[0] === null ? '-' : e.terminalDrift[0] + '..' + e.terminalDrift[1]);
        td('lab-mono', 'T ' + e.lensUnlockedTerminal + ' | F ' + e.lensLockedTerminal);
        tbody.appendChild(tr);
      });
    }

    function selectLabEnding(label) {
      if (!labEnding(label)) return;
      state.lab.selEnding = label;
      renderLabTable(state.lab.report);
      renderLabPhase(state.lab.report);
      var e = labEnding(label);
      setLabStatus('lab-route-status',
        e.reachable ? e.title + ': shortest route is ' + e.choiceCount + ' choices' : e.title + ' is unreachable',
        e.reachable ? 'ok' : 'bad');
      updateLabHash();
    }

    function renderLabPhase(rep) {
      var wrap = byId('lab-phase');
      var legend = byId('lab-phase-legend');
      if (!wrap) return;
      wrap.innerHTML = '';
      if (legend) legend.innerHTML = '';
      var W = 560, H = 340, L = 46, R = 14, T = 16, B = 38;
      var svg = doc.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Terminal trust versus drift phase plane');

      var clusters = {};
      var tMin = Infinity, tMax = -Infinity, dMin = Infinity, dMax = -Infinity;
      rep.endings.forEach(function (e) {
        e.terminalPoints.forEach(function (p) {
          if (p.trust === null || p.drift === null) return;
          var key = e.label + '|' + p.trust + '|' + p.drift + '|' + (p.lens ? 1 : 0);
          if (!clusters[key]) clusters[key] = { ending: e.label, trust: p.trust, drift: p.drift, lens: p.lens, n: 0 };
          clusters[key].n++;
          if (p.trust < tMin) tMin = p.trust;
          if (p.trust > tMax) tMax = p.trust;
          if (p.drift < dMin) dMin = p.drift;
          if (p.drift > dMax) dMax = p.drift;
        });
      });
      var dots = Object.keys(clusters).map(function (k) { return clusters[k]; });
      if (!dots.length) {
        var emptyText = doc.createElementNS(SVG_NS, 'text');
        emptyText.setAttribute('x', String(W / 2));
        emptyText.setAttribute('y', String(H / 2));
        emptyText.setAttribute('class', 'lab-axis');
        emptyText.setAttribute('text-anchor', 'middle');
        emptyText.textContent = 'No terminal states enumerated.';
        svg.appendChild(emptyText);
        wrap.appendChild(svg);
        return;
      }
      if (tMin === tMax) { tMin -= 0.5; tMax += 0.5; }
      if (dMin === dMax) { dMin -= 0.5; dMax += 0.5; }
      var tPad = (tMax - tMin) * 0.08;
      var dPad = (dMax - dMin) * 0.08;
      var x0 = tMin - tPad, x1 = tMax + tPad;
      var y0 = dMin - dPad, y1 = dMax + dPad;
      function px(v) { return L + (v - x0) / (x1 - x0) * (W - L - R); }
      function py(v) { return H - B - (v - y0) / (y1 - y0) * (H - T - B); }

      var loT = Math.floor(x0), hiT = Math.ceil(x1);
      var loD = Math.floor(y0), hiD = Math.ceil(y1);
      for (var ti = loT; ti <= hiT; ti++) {
        var gx = doc.createElementNS(SVG_NS, 'line');
        gx.setAttribute('class', 'lab-gridline');
        gx.setAttribute('x1', String(px(ti)));
        gx.setAttribute('x2', String(px(ti)));
        gx.setAttribute('y1', String(T));
        gx.setAttribute('y2', String(H - B));
        svg.appendChild(gx);
        var tx = doc.createElementNS(SVG_NS, 'text');
        tx.setAttribute('class', 'lab-axis');
        tx.setAttribute('x', String(px(ti)));
        tx.setAttribute('y', String(H - B + 16));
        tx.setAttribute('text-anchor', 'middle');
        tx.textContent = String(ti);
        svg.appendChild(tx);
      }
      for (var di = loD; di <= hiD; di++) {
        var gy = doc.createElementNS(SVG_NS, 'line');
        gy.setAttribute('class', 'lab-gridline');
        gy.setAttribute('x1', String(L));
        gy.setAttribute('x2', String(W - R));
        gy.setAttribute('y1', String(py(di)));
        gy.setAttribute('y2', String(py(di)));
        svg.appendChild(gy);
        var ty = doc.createElementNS(SVG_NS, 'text');
        ty.setAttribute('class', 'lab-axis');
        ty.setAttribute('x', String(L - 8));
        ty.setAttribute('y', String(py(di) + 3));
        ty.setAttribute('text-anchor', 'end');
        ty.textContent = String(di);
        svg.appendChild(ty);
      }
      var axX = doc.createElementNS(SVG_NS, 'line');
      axX.setAttribute('class', 'lab-axisline');
      axX.setAttribute('x1', String(L));
      axX.setAttribute('x2', String(W - R));
      axX.setAttribute('y1', String(H - B));
      axX.setAttribute('y2', String(H - B));
      svg.appendChild(axX);
      var axY = doc.createElementNS(SVG_NS, 'line');
      axY.setAttribute('class', 'lab-axisline');
      axY.setAttribute('x1', String(L));
      axY.setAttribute('x2', String(L));
      axY.setAttribute('y1', String(T));
      axY.setAttribute('y2', String(H - B));
      svg.appendChild(axY);
      var capX = doc.createElementNS(SVG_NS, 'text');
      capX.setAttribute('class', 'lab-axis');
      capX.setAttribute('x', String(W - R));
      capX.setAttribute('y', String(H - B + 30));
      capX.setAttribute('text-anchor', 'end');
      capX.textContent = 'trust_score';
      svg.appendChild(capX);
      var capY = doc.createElementNS(SVG_NS, 'text');
      capY.setAttribute('class', 'lab-axis');
      capY.setAttribute('x', String(L - 4));
      capY.setAttribute('y', String(T - 6));
      capY.setAttribute('text-anchor', 'start');
      capY.textContent = 'calibration_drift';
      svg.appendChild(capY);

      dots.forEach(function (d) {
        var g = doc.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'lab-dot' + (d.ending === state.lab.selEnding ? ' sel' : ' dim') + (d.lens ? '' : ' locked'));
        g.setAttribute('data-ending', d.ending);
        g.setAttribute('tabindex', '0');
        g.setAttribute('role', 'button');
        var title = doc.createElementNS(SVG_NS, 'title');
        title.textContent = Engine.endingTitle(d.ending) + ': trust ' + d.trust + ', drift ' + d.drift +
          ', lens ' + (d.lens ? 'unlocked' : 'locked') + ' (' + d.n + ' playthrough' + (d.n === 1 ? '' : 's') + ')';
        g.appendChild(title);
        g.setAttribute('aria-label', title.textContent);
        var c = doc.createElementNS(SVG_NS, 'circle');
        c.setAttribute('cx', String(px(d.trust)));
        c.setAttribute('cy', String(py(d.drift)));
        c.setAttribute('r', String(5 + Math.min(6, Math.round(Math.log2(d.n + 1) * 1.5))));
        g.appendChild(c);
        g.addEventListener('click', function () { selectLabEnding(d.ending); });
        g.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') {
            ev.preventDefault();
            selectLabEnding(d.ending);
          }
        });
        svg.appendChild(g);
      });
      wrap.appendChild(svg);

      if (legend) {
        rep.endings.forEach(function (e) {
          var li = doc.createElement('li');
          var sw = doc.createElement('span');
          sw.className = 'lab-legend-swatch';
          sw.setAttribute('data-ending', e.label);
          li.appendChild(sw);
          var tx = doc.createElement('span');
          tx.textContent = e.title;
          li.appendChild(tx);
          legend.appendChild(li);
        });
        var liLock = doc.createElement('li');
        var swLock = doc.createElement('span');
        swLock.className = 'lab-legend-swatch locked';
        liLock.appendChild(swLock);
        var txLock = doc.createElement('span');
        txLock.textContent = 'hollow = lens still locked';
        liLock.appendChild(txLock);
        legend.appendChild(liLock);
      }
    }

    function renderLabLeverage(rep) {
      var list = byId('lab-leverage');
      var detail = byId('lab-pivot-detail');
      if (!list) return;
      list.innerHTML = '';
      if (detail) detail.innerHTML = '';
      var maxLev = Math.max(1, rep.pivots.reduce(function (m, p) { return Math.max(m, p.leverage); }, 0));
      rep.pivots.forEach(function (p) {
        var li = doc.createElement('li');
        var btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = 'lab-lev-row' + (p.key === state.lab.selPivot ? ' sel' : '');
        btn.setAttribute('data-pivot', p.key);
        btn.addEventListener('click', function () { selectLabPivot(p.key); });

        var head = doc.createElement('span');
        head.className = 'lab-lev-head';
        var nm = doc.createElement('span');
        nm.textContent = p.label;
        var meta = doc.createElement('span');
        meta.className = 'lab-mono';
        meta.textContent = 'scene ' + (p.scene === null ? '-' : p.scene) + ' | ' + p.leverage + ' flips';
        head.appendChild(nm);
        head.appendChild(meta);
        btn.appendChild(head);

        var bar = doc.createElement('span');
        bar.className = 'lab-lev-bar';
        var fill = doc.createElement('span');
        fill.className = 'lab-lev-fill';
        fill.style.width = Math.round((p.leverage / maxLev) * 100) + '%';
        bar.appendChild(fill);
        btn.appendChild(bar);

        var metaRow = doc.createElement('span');
        metaRow.className = 'lab-lev-meta';
        metaRow.textContent = p.visits + ' visits | ' + p.pivotalContexts + ' pivotal | ' +
          p.options.length + ' options | ' + p.endingsCovered.length + ' endings';
        btn.appendChild(metaRow);

        li.appendChild(btn);
        list.appendChild(li);
      });

      var sel = null;
      rep.pivots.forEach(function (p) { if (p.key === state.lab.selPivot) sel = p; });
      if (sel && detail) {
        sel.options.forEach(function (o) {
          var div = doc.createElement('div');
          div.className = 'opt';
          var b = doc.createElement('b');
          b.textContent = '"' + o.text + '" | ' + o.paths + ' paths | ' + o.flips + ' flips';
          div.appendChild(b);
          var chips = doc.createElement('div');
          chips.className = 'lab-chips';
          o.endings.forEach(function (lbl) {
            var c = doc.createElement('span');
            c.className = 'lab-chip';
            c.textContent = Engine.endingTitle(lbl);
            chips.appendChild(c);
          });
          div.appendChild(chips);
          detail.appendChild(div);
        });
      }
    }

    function selectLabPivot(key) {
      state.lab.selPivot = key;
      renderLabLeverage(state.lab.report);
      updateLabHash();
    }

    function renderLabExport(rep) {
      var d = byId('lab-digest');
      if (d) d.textContent = rep.proof.digest;
      setLabStatus('lab-verify-out', 'one digest stamped per script; identical across JSON, CSV and Markdown');
    }

    function downloadText(name, text, mime) {
      try {
        if (!win.Blob || !(win.URL || win.webkitURL)) {
          setLabStatus('lab-verify-out', 'file downloads are unavailable in this context', 'bad');
          return;
        }
        var blob = new win.Blob([text], { type: mime || 'text/plain' });
        var urlApi = win.URL || win.webkitURL;
        var url = urlApi.createObjectURL(blob);
        var a = doc.createElement('a');
        a.href = url;
        a.download = name;
        a.style.display = 'none';
        doc.body.appendChild(a);
        a.click();
        setTimeout(function () {
          if (a.parentNode) a.parentNode.removeChild(a);
          urlApi.revokeObjectURL(url);
        }, 800);
      } catch (e) {
        setLabStatus('lab-verify-out', 'download failed: ' + (e && e.message ? e.message : e), 'bad');
      }
    }

    function labHashState() {
      var st = {};
      if (state.lab.selEnding) st.end = state.lab.selEnding;
      if (state.lab.selPivot) st.piv = state.lab.selPivot;
      if (state.lab.view) st.view = state.lab.view;
      return st;
    }

    function updateLabHash() {
      if (!Lab || state.screen !== 'lab') return;
      var h = Lab.encodeBookmark(labHashState());
      if (!h) return;
      try {
        if (win.history && typeof win.history.replaceState === 'function') {
          win.history.replaceState(null, '', h);
        } else if (win.location) {
          win.location.hash = h;
        }
      } catch (e) {
        /* ignore: hash persistence is a nicety */
      }
    }

    function applyLabHash() {
      if (!Lab || !win.location) return false;
      var st = Lab.decodeBookmark(win.location.hash || '');
      if (!st) return false;
      if (st.end) state.lab.selEnding = st.end;
      if (st.piv) state.lab.selPivot = st.piv;
      if (st.view) state.lab.view = st.view;
      return true;
    }

    function applyLabView(scroll) {
      var panelId = LAB_VIEW_PANELS[state.lab.view] || null;
      doc.querySelectorAll('.lab-panel').forEach(function (p) {
        p.setAttribute('data-focus', panelId && p.id === panelId ? 'yes' : 'no');
      });
      if (scroll !== false && panelId) {
        var el = byId(panelId);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ block: 'start' });
        }
      }
    }

    function copyLabLink() {
      var h = Lab.encodeBookmark(labHashState());
      if (!h) {
        setLabStatus('lab-verify-out', 'current state cannot be encoded into a link', 'bad');
        return;
      }
      var base = (win.location && win.location.href ? win.location.href.split('#')[0] : '');
      var link = base + h;
      if (win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
        win.navigator.clipboard.writeText(link).then(function () {
          setLabStatus('lab-verify-out', 'share link copied: ' + h, 'ok');
        }, function () {
          setLabStatus('lab-verify-out', 'clipboard denied; link is ' + link, 'bad');
        });
      } else {
        setLabStatus('lab-verify-out', 'copy manually: ' + link);
      }
    }

    function runLabVerify() {
      var rep = state.lab.report;
      if (!rep) return;
      var clean = Lab.verifyProof(rep.proof);
      var forged = Lab.tamperProof(rep.proof);
      var tampered = Lab.verifyProof(forged);
      var out = byId('lab-verify-out');
      if (!out) return;
      if (clean.ok && !tampered.ok) {
        out.className = 'lab-status ok';
        out.textContent = 'clean payload: sha-256 match | forged payload: caught (' + tampered.reason + ')';
      } else {
        out.className = 'lab-status bad';
        out.textContent = 'unexpected result: clean=' + (clean.ok ? 'ok' : clean.reason) +
          ' forged=' + (tampered.ok ? 'not caught' : tampered.reason);
      }
    }

    function runLabTests() {
      var list = byId('lab-test-list');
      var sum = byId('lab-tests-summary');
      if (!list) return;
      list.innerHTML = '';
      if (sum) {
        sum.className = 'lab-status';
        sum.textContent = 'running deterministic self-tests...';
      }
      var results = Lab.runSelfTests(labSource());
      state.lab.tests = results;
      var pass = results.filter(function (r) { return r.pass; }).length;
      if (sum) {
        sum.className = 'lab-status ' + (pass === results.length ? 'ok' : 'bad');
        sum.textContent = pass + ' of ' + results.length + ' self-tests passing';
      }
      results.forEach(function (r) {
        var li = doc.createElement('li');
        li.className = r.pass ? 'pass' : 'fail';
        var id = doc.createElement('span');
        id.className = 'tid';
        id.textContent = r.id;
        var name = doc.createElement('span');
        name.textContent = (r.pass ? 'PASS ' : 'FAIL ') + r.name + ' (' + r.detail + ')';
        li.appendChild(id);
        li.appendChild(name);
        list.appendChild(li);
      });
    }

    function stopLabReplay() {
      if (state.lab.replayTimer) {
        clearInterval(state.lab.replayTimer);
        state.lab.replayTimer = null;
      }
      state.lab.replayAdvancing = false;
      state.lab.replaySteps = null;
      state.lab.replayIndex = 0;
    }

    function stepShortestRoute() {
      var rep = state.lab.report;
      if (!rep) return;
      var e = labEnding(state.lab.selEnding) || rep.endings[0] || null;
      if (!e || !e.reachable || !e.shortestChoices || !e.shortestChoices.length) {
        setLabStatus('lab-route-status', 'no playable route is recorded for this ending', 'bad');
        return;
      }
      setLabStatus('lab-route-status', 'replaying shortest route to ' + e.title + '...', 'ok');
      var steps = e.shortestChoices.slice();
      startNewGame(labSource());
      state.lab.replaySteps = steps;
      state.lab.replayIndex = 0;
      state.lab.replayTimer = setInterval(replayTick, state.lab.replayMs || 240);
    }

    function replayTick() {
      var rt = state.runtime;
      var steps = state.lab.replaySteps;
      if (!rt || !steps || state.screen !== 'play') {
        stopLabReplay();
        return;
      }
      var cur = rt.current;
      if (!cur) {
        stopLabReplay();
        return;
      }
      state.lab.replayAdvancing = true;
      try {
        if (cur.type === 'say') {
          handleAdvance();
        } else if (cur.type === 'menu') {
          var step = steps[state.lab.replayIndex];
          if (!step) {
            stopLabReplay();
            return;
          }
          state.lab.replayIndex++;
          pickChoice(step.index);
        } else {
          stopLabReplay();
        }
      } finally {
        state.lab.replayAdvancing = false;
      }
    }

    function bindEvents() {
      var judgeDemoButton = byId('judge-demo-run');
      if (judgeDemoButton) judgeDemoButton.addEventListener('click', runJudgeDemo);

      doc.querySelectorAll('[data-action]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var action = btn.getAttribute('data-action');
          if (action === 'new') startNewGame(state.canonicalSource);
          else if (action === 'continue') openSlotsDialog('load');
          else if (action === 'gallery') showScreen('gallery');
          else if (action === 'inspector') showScreen('inspector');
          else if (action === 'lab') { if (Lab) showScreen('lab'); }
          else if (action === 'menu') showScreen('menu');
        });
      });

      var dialogueEl = byId('dialogue');
      if (dialogueEl) {
        dialogueEl.addEventListener('click', function () {
          handleAdvance();
        });
      }

      var stageEl = byId('stage');
      if (stageEl) {
        stageEl.addEventListener('click', function () {
          handleAdvance();
        });
      }

      doc.querySelectorAll('[data-act]').forEach(function (btn) {
        btn.addEventListener('click', function (ev) {
          ev.stopPropagation();
          var act = btn.getAttribute('data-act');
          if (act === 'back') handleRollback();
          else if (act === 'history') openHistoryDialog();
          else if (act === 'auto') toggleAuto();
          else if (act === 'skip') toggleSkip();
          else if (act === 'save') openSlotsDialog('save');
          else if (act === 'load') openSlotsDialog('load');
          else if (act === 'map') toggleMapDrawer();
          else if (act === 'settings') openSettingsDialog();
          else if (act === 'menu') showScreen('menu');
          else if (act === 'again') startNewGame();
          else if (act === 'gallery') showScreen('gallery');
        });
      });

      doc.querySelectorAll('dialog [data-close]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var dlg = btn.closest('dialog');
          closeDialog(dlg);
        });
      });

      var speedInput = byId('set-speed');
      var speedOut = byId('set-speed-out');
      if (speedInput) {
        speedInput.addEventListener('input', function () {
          var val = Number(speedInput.value) || 0;
          state.settings.cps = val;
          doc.documentElement.style.setProperty('--type-cps', String(val));
          if (speedOut) {
            speedOut.textContent = val >= 120 || val <= 0 ? 'Instant' : val + ' characters per second';
          }
          saveStorage();
        });
      }

      var lockedCheck = byId('set-locked');
      if (lockedCheck) {
        lockedCheck.addEventListener('change', function () {
          state.settings.showLocked = Boolean(lockedCheck.checked);
          saveStorage();
          if (state.runtime && state.runtime.current && state.runtime.current.type === 'menu') {
            renderChoices(state.runtime.current);
          }
        });
      }

      var parallaxCheck = byId('set-parallax');
      if (parallaxCheck) {
        parallaxCheck.addEventListener('change', function () {
          state.settings.parallax = Boolean(parallaxCheck.checked);
          if (!state.settings.parallax) {
            doc.documentElement.style.setProperty('--px', '0');
            doc.documentElement.style.setProperty('--py', '0');
          }
          saveStorage();
        });
      }

      var hotkeysCheck = byId('set-hotkeys');
      if (hotkeysCheck) {
        hotkeysCheck.addEventListener('change', function () {
          state.settings.hotkeys = Boolean(hotkeysCheck.checked);
          saveStorage();
        });
      }

      /* Destructive wipe needs a second click, not a modal confirm. */
      var wipeBtn = byId('btn-wipe');
      if (wipeBtn) {
        var WIPE_LABEL = wipeBtn.textContent || 'Erase saves, seen text and found endings';
        var wipeArmed = false;
        var wipeTimer = null;
        var disarmWipe = function () {
          wipeArmed = false;
          if (wipeTimer) {
            clearTimeout(wipeTimer);
            wipeTimer = null;
          }
          wipeBtn.removeAttribute('data-armed');
          wipeBtn.textContent = WIPE_LABEL;
        };
        wipeBtn.addEventListener('click', function () {
          if (!wipeArmed) {
            wipeArmed = true;
            wipeBtn.setAttribute('data-armed', 'yes');
            wipeBtn.textContent = 'Click again to erase everything';
            wipeTimer = setTimeout(disarmWipe, 4000);
            return;
          }
          disarmWipe();
          wipeAllProgress();
        });
      }

      var editor = byId('src-editor');
      if (editor) {
        editor.addEventListener('input', function () {
          runInspectorAudit();
        });
      }

      var resetBtn = byId('btn-reset');
      if (resetBtn) {
        resetBtn.addEventListener('click', function () {
          if (editor) editor.value = state.canonicalSource;
          runInspectorAudit();
        });
      }

      var copyBtn = byId('btn-copy');
      if (copyBtn) {
        copyBtn.addEventListener('click', function () {
          var reportText = formatAuditPlaintext(state.inspectorAudit || runInspectorAudit());
          if (win.navigator && win.navigator.clipboard && typeof win.navigator.clipboard.writeText === 'function') {
            win.navigator.clipboard.writeText(reportText).catch(function () {});
          }
        });
      }

      var playScriptBtn = byId('btn-play-script');
      if (playScriptBtn) {
        playScriptBtn.addEventListener('click', function () {
          var src = editor && editor.value ? editor.value : state.canonicalSource;
          var audit = Engine.auditScript(src);
          state.inspectorAudit = audit;
          renderInspectorReport(audit);
          if (audit.program.labels && audit.program.labels.start) {
            startNewGame(src);
          }
        });
      }

      /* Roving tabindex needs the ARIA tabs arrow-key contract or the
         inactive tabs are unreachable by keyboard. */
      var TAB_ORDER = ['audit', 'graph', 'endings'];
      doc.querySelectorAll('.tabs [data-tab]').forEach(function (tabBtn) {
        tabBtn.addEventListener('click', function () {
          switchInspectorTab(tabBtn.getAttribute('data-tab'));
        });
        tabBtn.addEventListener('keydown', function (ev) {
          var idx = TAB_ORDER.indexOf(tabBtn.getAttribute('data-tab'));
          var next = -1;
          if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = (idx + 1) % TAB_ORDER.length;
          else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = (idx + TAB_ORDER.length - 1) % TAB_ORDER.length;
          else if (ev.key === 'Home') next = 0;
          else if (ev.key === 'End') next = TAB_ORDER.length - 1;
          if (idx < 0 || next < 0 || next === idx) return;
          ev.preventDefault();
          switchInspectorTab(TAB_ORDER[next]);
          var target = byId('tab-' + TAB_ORDER[next]);
          if (target && typeof target.focus === 'function') target.focus();
        });
      });

      doc.querySelectorAll('[data-zoom-set]').forEach(function (zoomBtn) {
        zoomBtn.addEventListener('click', function () {
          setGraphZoom(zoomBtn.getAttribute('data-zoom-set'));
        });
      });

      if (Lab) {
        var stepBtn = byId('lab-step-route');
        if (stepBtn) stepBtn.addEventListener('click', function () { stepShortestRoute(); });
        var expJson = byId('lab-exp-json');
        if (expJson) expJson.addEventListener('click', function () {
          if (state.lab.report) downloadText('glass-meridian-proof.json', Lab.exportJson(state.lab.report.proof), 'application/json');
        });
        var expCsv = byId('lab-exp-csv');
        if (expCsv) expCsv.addEventListener('click', function () {
          if (state.lab.report) downloadText('glass-meridian-proof.csv', Lab.exportCsv(state.lab.report.proof), 'text/csv');
        });
        var expMd = byId('lab-exp-md');
        if (expMd) expMd.addEventListener('click', function () {
          if (state.lab.report) downloadText('glass-meridian-proof.md', Lab.exportMarkdown(state.lab.report.proof), 'text/markdown');
        });
        var copyLinkBtn = byId('lab-copy-link');
        if (copyLinkBtn) copyLinkBtn.addEventListener('click', function () { copyLabLink(); });
        var verifyBtn = byId('lab-verify');
        if (verifyBtn) verifyBtn.addEventListener('click', function () { runLabVerify(); });
        var testsBtn = byId('lab-run-tests');
        if (testsBtn) testsBtn.addEventListener('click', function () { runLabTests(); });
      }

      /* On a phone the dialogue box grows with the line, and the choices sit just above it. */
      var stageWrapEl = byId('stage-wrap');
      var dialogueBox = byId('dialogue');
      if (stageWrapEl && dialogueBox && typeof win.ResizeObserver === 'function') {
        new win.ResizeObserver(function () {
          stageWrapEl.style.setProperty('--dialogue-h', dialogueBox.offsetHeight + 'px');
        }).observe(dialogueBox);
      }

      if (win.addEventListener) {
        win.addEventListener('pointermove', function (ev) {
          if (!state.settings.parallax) return;
          var w = win.innerWidth || 1280;
          var h = win.innerHeight || 720;
          var px = ((ev.clientX / w) - 0.5) * 2;
          var py = ((ev.clientY / h) - 0.5) * 2;
          doc.documentElement.style.setProperty('--px', px.toFixed(3));
          doc.documentElement.style.setProperty('--py', py.toFixed(3));
        });

        win.addEventListener('keydown', function (ev) {
          if (ev.key === 'Shift') {
            state.shiftHeld = true;
            updateDockToggleButtons();
          }

          var openDlg = doc.querySelector('dialog[open]');
          if (openDlg) {
            if (ev.key === 'Escape') {
              ev.preventDefault();
              closeDialog(openDlg);
            }
            return;
          }

          /* A focused control owns the keyboard: Enter and Space must activate
             it natively instead of advancing the story, and single-character
             shortcuts must not fire over it. Escape stays global. */
          var el = doc.activeElement;
          var interactive = false;
          if (el && el !== doc.body) {
            var t = el.tagName ? el.tagName.toLowerCase() : '';
            var role = el.getAttribute ? String(el.getAttribute('role') || '') : '';
            interactive = t === 'textarea' || t === 'input' || t === 'select' ||
              t === 'button' || t === 'a' ||
              role === 'button' || role === 'link' || role === 'tab' ||
              role === 'checkbox' || role === 'switch' || role === 'menuitem' ||
              role === 'option' || role === 'textbox' ||
              el.isContentEditable === true ||
              (el.getAttribute && el.getAttribute('tabindex') !== null);
          }

          if (state.screen === 'play') {
            if (interactive) {
              if (ev.key === 'Escape') {
                ev.preventDefault();
                if (state.mapOpen) toggleMapDrawer(false);
                else showScreen('menu');
              }
              return;
            }
            var charKeys = state.settings.hotkeys !== false;
            if (ev.key === 'Enter' || ev.key === 'ArrowRight' || (ev.key === ' ' && charKeys)) {
              if (state.runtime && state.runtime.current && state.runtime.current.type === 'say') {
                ev.preventDefault();
                handleAdvance();
              }
            } else if (ev.key === 'ArrowLeft' || ev.key === 'Backspace') {
              ev.preventDefault();
              handleRollback();
            } else if (charKeys && /^[1-9]$/.test(ev.key)) {
              var btn = doc.querySelector('.choice[data-hotkey="' + ev.key + '"]');
              if (btn) {
                ev.preventDefault();
                btn.click();
              }
            } else if (charKeys && (ev.key === 'h' || ev.key === 'H')) {
              ev.preventDefault();
              openHistoryDialog();
            } else if (charKeys && (ev.key === 'm' || ev.key === 'M')) {
              ev.preventDefault();
              toggleMapDrawer();
            } else if (charKeys && (ev.key === 'a' || ev.key === 'A')) {
              ev.preventDefault();
              toggleAuto();
            } else if (charKeys && (ev.key === 's' || ev.key === 'S')) {
              ev.preventDefault();
              toggleSkip();
            } else if (ev.key === 'Escape') {
              ev.preventDefault();
              if (state.mapOpen) toggleMapDrawer(false);
              else showScreen('menu');
            }
          } else if (state.screen !== 'menu' && ev.key === 'Escape') {
            ev.preventDefault();
            showScreen('menu');
          }
        });

        win.addEventListener('keyup', function (ev) {
          if (ev.key === 'Shift') {
            state.shiftHeld = false;
            updateDockToggleButtons();
          }
        });
      }
    }

    function init() {
      loadStorage();
      if (state.canonicalSource) {
        compileSource(state.canonicalSource);
        var editor = byId('src-editor');
        if (editor) editor.value = state.canonicalSource;
      } else if (typeof win.fetch === 'function') {
        win.fetch('game/script.rpy')
          .then(function (r) { return r.text(); })
          .then(function (txt) {
            state.canonicalSource = txt;
            compileSource(txt);
            var editor = byId('src-editor');
            if (editor && !editor.value) editor.value = txt;
          })
          .catch(function () {});
      }
      bindEvents();
      updateMenuHints();
      var labMenuItem = byId('menu-item-lab');
      if (labMenuItem) labMenuItem.hidden = !Lab;
      var labScreen = byId('screen-lab');
      if (labScreen && !Lab) labScreen.hidden = true;
      if (Lab && win.addEventListener) {
        win.addEventListener('hashchange', function () {
          if (applyLabHash()) showScreen('lab');
        });
      }
      if (applyLabHash()) showScreen('lab');
      return api;
    }

    var api = {
      state: state,
      init: init,
      showScreen: showScreen,
      startNewGame: startNewGame,
      handleAdvance: handleAdvance,
      pickChoice: pickChoice,
      handleRollback: handleRollback,
      openHistoryDialog: openHistoryDialog,
      openSlotsDialog: openSlotsDialog,
      openSettingsDialog: openSettingsDialog,
      toggleMapDrawer: toggleMapDrawer,
      runInspectorAudit: runInspectorAudit,
      switchInspectorTab: switchInspectorTab,
      wipeAllProgress: wipeAllProgress,
      runJudgeDemo: runJudgeDemo
    };

    return init();
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { createApp: createApp, ENDING_CATALOG: ENDING_CATALOG };
  }
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    window.GlassMeridianApp = { createApp: createApp, ENDING_CATALOG: ENDING_CATALOG };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        window.glassMeridian = createApp(document, window);
      });
    } else {
      window.glassMeridian = createApp(document, window);
    }
  }
})(typeof self !== 'undefined' ? self : this);
