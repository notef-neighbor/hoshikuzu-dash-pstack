(function () {
  'use strict';

  const STORAGE_BEST_KEY = 'hoshikuzu_dash_best_score';
  const STORAGE_MUTED_KEY = 'hoshikuzu_dash_muted';
  const MAX_LIVES = 3;
  const MAX_COMBO = 8;
  const LEVEL_DURATION = 15;
  const MAX_PLAYFIELD_WIDTH = 560;
  const STAR_SEMITONES = [0, 2, 4, 7, 9, 12, 14, 16];

  const PHASE = Object.freeze({
    TITLE: 'title',
    PLAYING: 'playing',
    PAUSED: 'paused',
    GAMEOVER: 'gameover',
  });

  const TRANSITIONS = Object.freeze({
    [PHASE.TITLE]: [PHASE.PLAYING],
    [PHASE.PLAYING]: [PHASE.PAUSED, PHASE.GAMEOVER, PHASE.PLAYING],
    [PHASE.PAUSED]: [PHASE.PLAYING, PHASE.TITLE],
    [PHASE.GAMEOVER]: [PHASE.PLAYING, PHASE.TITLE],
  });

  const dom = {
    canvas: document.getElementById('game-canvas'),
    hud: document.getElementById('hud'),
    hudScore: document.getElementById('hud-score'),
    hudCombo: document.getElementById('hud-combo'),
    hudLevel: document.getElementById('hud-level'),
    hudShield: document.getElementById('hud-shield'),
    hudLives: document.getElementById('hud-lives'),
    hearts: Array.from(document.querySelectorAll('#hud-lives .heart')),
    btnMute: document.getElementById('btn-mute'),
    btnPause: document.getElementById('btn-pause'),
    overlayTitle: document.getElementById('overlay-title'),
    overlayPause: document.getElementById('overlay-pause'),
    overlayGameover: document.getElementById('overlay-gameover'),
    titleBestWrap: document.getElementById('title-best-wrap'),
    titleBestScore: document.getElementById('title-best-score'),
    gameoverScore: document.getElementById('gameover-score'),
    gameoverBest: document.getElementById('gameover-best'),
    gameoverLevel: document.getElementById('gameover-level'),
    gameoverNewBest: document.getElementById('gameover-new-best'),
    btnStart: document.getElementById('btn-start'),
    btnResume: document.getElementById('btn-resume'),
    btnToTitle: document.getElementById('btn-to-title'),
    btnRetry: document.getElementById('btn-retry'),
    btnGameoverTitle: document.getElementById('btn-gameover-title'),
  };

  const ctx = dom.canvas.getContext('2d');

  function readBestScore() {
    try {
      const raw = window.localStorage.getItem(STORAGE_BEST_KEY);
      const parsed = Number.parseInt(raw || '0', 10);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    } catch (_err) {
      return 0;
    }
  }

  function writeBestScore(value) {
    try {
      window.localStorage.setItem(STORAGE_BEST_KEY, String(Math.max(0, Math.floor(value))));
    } catch (_err) {}
  }

  function readMuted() {
    try {
      return window.localStorage.getItem(STORAGE_MUTED_KEY) === '1';
    } catch (_err) {
      return false;
    }
  }

  function writeMuted(value) {
    try {
      window.localStorage.setItem(STORAGE_MUTED_KEY, value ? '1' : '0');
    } catch (_err) {}
  }

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function randomRange(min, max) {
    return min + Math.random() * (max - min);
  }

  function createBgStars() {
    const stars = [];
    const layerCounts = [46, 38, 24];
    for (let layer = 0; layer < layerCounts.length; layer += 1) {
      const count = layerCounts[layer];
      for (let i = 0; i < count; i += 1) {
        stars.push({
          xNorm: Math.random(),
          yNorm: Math.random(),
          layer,
          size: layer === 0 ? randomRange(0.7, 1.3) : layer === 1 ? randomRange(1.2, 2.0) : randomRange(1.8, 2.9),
          twinklePhase: Math.random() * Math.PI * 2,
          alpha: layer === 0 ? randomRange(0.28, 0.52) : layer === 1 ? randomRange(0.48, 0.78) : randomRange(0.72, 1.0),
        });
      }
    }
    return stars;
  }

  const viewport = {
    viewW: Math.max(320, window.innerWidth || 320),
    viewH: Math.max(320, window.innerHeight || 320),
    dpr: Math.min(window.devicePixelRatio || 1, 2.5),
    playLeft: 0,
    playWidth: 320,
  };

  const input = {
    left: false,
    right: false,
    pointerActive: false,
    pointerId: null,
    targetX: 0,
  };

  const state = {
    phase: PHASE.TITLE,
    score: 0,
    bestScore: readBestScore(),
    isNewBest: false,
    lives: MAX_LIVES,
    streak: 0,
    combo: 1,
    level: 1,
    elapsed: 0,
    animTime: 0,
    shieldActive: false,
    invulnTimer: 0,
    shakeTimer: 0,
    shakeIntensity: 0,
    damageFlash: 0,
    damageFlashColor: 'red',
    levelBannerTimer: 0,
    muted: readMuted(),
    ship: {
      x: 0,
      y: 0,
      vx: 0,
      tilt: 0,
      radius: 17,
      width: 36,
      height: 46,
    },
    entities: [],
    particles: [],
    popups: [],
    bgStars: createBgStars(),
    spawnTimers: {
      star: 0.6,
      meteor: 1.0,
      shieldCooldown: 18,
    },
  };

  function createSoundEngine() {
    let audioCtx = null;
    let noiseBuffer = null;

    function ensureContext() {
      if (state.muted) {
        return null;
      }
      if (!audioCtx) {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtor) {
          return null;
        }
        try {
          audioCtx = new AudioCtor();
        } catch (_err) {
          return null;
        }
      }
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(function () {});
      }
      return audioCtx;
    }

    function getNoiseBuffer(ac) {
      if (noiseBuffer) {
        return noiseBuffer;
      }
      const length = Math.floor(ac.sampleRate * 0.35);
      const buffer = ac.createBuffer(1, length, ac.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) {
        data[i] = Math.random() * 2 - 1;
      }
      noiseBuffer = buffer;
      return noiseBuffer;
    }

    function playTone(ac, type, freqStart, freqEnd, startTime, duration, peakGain) {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freqStart, startTime);
      if (freqEnd !== freqStart) {
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), startTime + duration);
      }
      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.linearRampToValueAtTime(peakGain, startTime + Math.min(0.015, duration * 0.25));
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(startTime);
      osc.stop(startTime + duration + 0.02);
    }

    return {
      unlock() {
        ensureContext();
      },

      playStar(combo) {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        const idx = clamp(combo - 1, 0, STAR_SEMITONES.length - 1);
        const baseFreq = 523.25 * Math.pow(2, STAR_SEMITONES[idx] / 12);
        playTone(ac, 'sine', baseFreq, baseFreq * 1.18, now, 0.14, 0.14);
        playTone(ac, 'triangle', baseFreq * 2, baseFreq * 2.02, now + 0.02, 0.11, 0.06);
      },

      playStarMiss() {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        playTone(ac, 'triangle', 230, 145, now, 0.12, 0.065);
      },

      playMeteorHit() {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        playTone(ac, 'sine', 148, 42, now, 0.28, 0.24);
        playTone(ac, 'sawtooth', 96, 34, now, 0.22, 0.09);

        const src = ac.createBufferSource();
        src.buffer = getNoiseBuffer(ac);
        const filter = ac.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(1100, now);
        filter.frequency.exponentialRampToValueAtTime(180, now + 0.24);
        const gain = ac.createGain();
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
        src.connect(filter);
        filter.connect(gain);
        gain.connect(ac.destination);
        src.start(now);
        src.stop(now + 0.26);
      },

      playShieldPickup() {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        const notes = [523.25, 659.25, 1046.5];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(ac, 'sine', notes[i], notes[i] * 1.03, now + i * 0.055, 0.18, 0.12);
        }
      },

      playShieldBlock() {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        playTone(ac, 'triangle', 880, 1480, now, 0.14, 0.14);
        playTone(ac, 'sine', 660, 1174.66, now + 0.03, 0.18, 0.11);
      },

      playLevelUp() {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        const notes = [523.25, 659.25, 783.99, 1046.5];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(ac, 'triangle', notes[i], notes[i], now + i * 0.07, 0.2, 0.12);
        }
      },

      playGameOver() {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        const notes = [392.0, 329.63, 246.94];
        for (let i = 0; i < notes.length; i += 1) {
          playTone(ac, 'triangle', notes[i], notes[i] * 0.94, now + i * 0.15, 0.34, 0.13);
        }
      },

      playUiClick() {
        const ac = ensureContext();
        if (!ac) {
          return;
        }
        const now = ac.currentTime;
        playTone(ac, 'sine', 620, 840, now, 0.065, 0.09);
      },
    };
  }

  const audio = createSoundEngine();

  function getShipMargin() {
    return state.ship.width * 0.65;
  }

  function clampShipX(x) {
    const margin = getShipMargin();
    return clamp(x, viewport.playLeft + margin, viewport.playLeft + viewport.playWidth - margin);
  }

  function resizeCanvas(centerShip) {
    const prevPlayLeft = viewport.playLeft;
    const prevPlayWidth = viewport.playWidth;

    viewport.viewW = Math.max(320, window.innerWidth || 320);
    viewport.viewH = Math.max(320, window.innerHeight || 320);
    viewport.dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    dom.canvas.width = Math.round(viewport.viewW * viewport.dpr);
    dom.canvas.height = Math.round(viewport.viewH * viewport.dpr);
    ctx.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);

    viewport.playWidth = Math.min(viewport.viewW, MAX_PLAYFIELD_WIDTH);
    viewport.playLeft = (viewport.viewW - viewport.playWidth) * 0.5;

    const shipScale = clamp(viewport.playWidth / 420, 0.86, 1.1);
    state.ship.width = 36 * shipScale;
    state.ship.height = 46 * shipScale;
    state.ship.radius = 17 * shipScale;
    state.ship.y = viewport.viewH - Math.max(72, viewport.viewH * 0.11);

    if (centerShip || prevPlayWidth <= 0) {
      state.ship.x = viewport.playLeft + viewport.playWidth * 0.5;
    } else {
      const ratio = (state.ship.x - prevPlayLeft) / prevPlayWidth;
      state.ship.x = clampShipX(viewport.playLeft + ratio * viewport.playWidth);
      for (let i = 0; i < state.entities.length; i += 1) {
        const entity = state.entities[i];
        const eRatio = (entity.x - prevPlayLeft) / prevPlayWidth;
        entity.x = clamp(
          viewport.playLeft + eRatio * viewport.playWidth,
          viewport.playLeft + entity.radius,
          viewport.playLeft + viewport.playWidth - entity.radius
        );
      }
    }
  }

  function addParticles(x, y, count, options) {
    for (let i = 0; i < count; i += 1) {
      const angle = options.angleMin !== undefined
        ? randomRange(options.angleMin, options.angleMax)
        : Math.random() * Math.PI * 2;
      const speed = randomRange(options.speedMin, options.speedMax);
      const maxLife = randomRange(options.lifeMin, options.lifeMax);
      const color = Array.isArray(options.colors)
        ? options.colors[Math.floor(Math.random() * options.colors.length)]
        : options.colors;
      state.particles.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size: randomRange(options.sizeMin, options.sizeMax),
        life: maxLife,
        maxLife,
        color,
        shape: options.shape || 'circle',
      });
    }
  }

  function addRingParticle(x, y, color, size) {
    state.particles.push({
      x,
      y,
      vx: 0,
      vy: 0,
      size,
      life: 0.34,
      maxLife: 0.34,
      color,
      shape: 'ring',
    });
  }

  function addPopup(x, y, text, color, scale) {
    state.popups.push({
      x,
      y,
      vy: -64,
      text,
      color,
      life: 0.92,
      maxLife: 0.92,
      scale: scale || 1,
    });
  }

  function triggerComboPop() {
    dom.hudCombo.classList.remove('is-popping');
    void dom.hudCombo.offsetWidth;
    dom.hudCombo.classList.add('is-popping');
  }

  function syncMuteUI() {
    dom.btnMute.setAttribute('aria-pressed', state.muted ? 'true' : 'false');
  }

  function syncTitleBestUI() {
    if (state.bestScore > 0) {
      dom.titleBestWrap.hidden = false;
      dom.titleBestScore.textContent = state.bestScore.toLocaleString('ja-JP');
    } else {
      dom.titleBestWrap.hidden = true;
    }
  }

  function syncGameoverUI() {
    dom.gameoverScore.textContent = state.score.toLocaleString('ja-JP');
    dom.gameoverBest.textContent = state.bestScore.toLocaleString('ja-JP');
    dom.gameoverLevel.textContent = 'Lv.' + state.level;
    dom.gameoverNewBest.hidden = !state.isNewBest;
  }

  function syncHud(popCombo) {
    dom.hudScore.textContent = state.score.toLocaleString('ja-JP');
    dom.hudCombo.textContent = 'x' + state.combo;
    const tier = state.combo >= 6 ? '4' : state.combo >= 4 ? '3' : state.combo >= 2 ? '2' : '1';
    dom.hudCombo.dataset.tier = tier;
    if (popCombo && state.combo >= 2) {
      triggerComboPop();
    }
    dom.hudLevel.textContent = 'Lv.' + state.level;
    dom.hudShield.hidden = !state.shieldActive;
    dom.hudLives.setAttribute('aria-label', 'ライフ ' + state.lives + '/' + MAX_LIVES);
    for (let i = 0; i < dom.hearts.length; i += 1) {
      const filled = i < state.lives;
      dom.hearts[i].classList.toggle('is-filled', filled);
      dom.hearts[i].classList.toggle('is-lost', !filled);
    }
  }

  function applyPhaseToDOM(phase) {
    document.body.dataset.phase = phase;
    dom.overlayTitle.setAttribute('aria-hidden', phase === PHASE.TITLE ? 'false' : 'true');
    dom.overlayPause.setAttribute('aria-hidden', phase === PHASE.PAUSED ? 'false' : 'true');
    dom.overlayGameover.setAttribute('aria-hidden', phase === PHASE.GAMEOVER ? 'false' : 'true');
    dom.hud.setAttribute(
      'aria-hidden',
      phase === PHASE.PLAYING || phase === PHASE.PAUSED ? 'false' : 'true'
    );
    dom.btnPause.setAttribute('aria-label', phase === PHASE.PAUSED ? '再開' : '一時停止');

    const active = document.activeElement;
    if (active && active !== document.body && typeof active.blur === 'function') {
      const parentOverlay = active.closest('.overlay');
      if (parentOverlay && parentOverlay.getAttribute('aria-hidden') === 'true') {
        active.blur();
      }
    }
  }

  function clearInputs() {
    input.left = false;
    input.right = false;
    input.pointerActive = false;
    input.pointerId = null;
  }

  function setPhase(nextPhase) {
    const allowed = TRANSITIONS[state.phase];
    if (!allowed || allowed.indexOf(nextPhase) === -1) {
      return false;
    }
    state.phase = nextPhase;
    if (nextPhase !== PHASE.PLAYING) {
      clearInputs();
    }
    if (nextPhase === PHASE.TITLE) {
      syncTitleBestUI();
    } else if (nextPhase === PHASE.GAMEOVER) {
      syncGameoverUI();
    }
    applyPhaseToDOM(nextPhase);
    return true;
  }

  function triggerGameOver() {
    if (state.score > state.bestScore) {
      state.bestScore = state.score;
      state.isNewBest = true;
    }
    writeBestScore(state.bestScore);
    audio.playGameOver();
    setPhase(PHASE.GAMEOVER);
  }

  function drawFivePointStar(context, outerR, innerR) {
    context.beginPath();
    for (let i = 0; i < 10; i += 1) {
      const r = i % 2 === 0 ? outerR : innerR;
      const angle = (i * Math.PI) / 5 - Math.PI / 2;
      const px = Math.cos(angle) * r;
      const py = Math.sin(angle) * r;
      if (i === 0) {
        context.moveTo(px, py);
      } else {
        context.lineTo(px, py);
      }
    }
    context.closePath();
  }

  const ENTITY_SPECS = Object.freeze({
    star: {
      baseRadius: 15,
      speedMult: 0.96,
      hitScale: 1.18,
      onHit(entity) {
        state.streak += 1;
        state.combo = Math.min(MAX_COMBO, state.streak);
        const points = 100 * state.combo;
        state.score += points;
        if (state.score > state.bestScore) {
          state.bestScore = state.score;
          state.isNewBest = true;
          writeBestScore(state.bestScore);
        }
        addParticles(entity.x, entity.y, 14, {
          speedMin: 45,
          speedMax: 175,
          sizeMin: 2.2,
          sizeMax: 5.2,
          lifeMin: 0.28,
          lifeMax: 0.56,
          colors: ['#fff7c2', '#ffd24c', '#7dd3fc', '#ffffff'],
          shape: 'star',
        });
        addRingParticle(entity.x, entity.y, '#fde047', entity.radius * 1.1);
        const label = state.combo >= 2 ? '+' + points + ' x' + state.combo + '!' : '+' + points;
        const popupColor = state.combo >= 6 ? '#fda4af' : state.combo >= 4 ? '#fde047' : '#bae6fd';
        addPopup(entity.x, entity.y - 10, label, popupColor, state.combo >= 4 ? 1.14 : 1);
        audio.playStar(state.combo);
        syncHud(true);
        return true;
      },
      onMiss() {
        if (state.streak > 0 || state.combo > 1) {
          state.streak = 0;
          state.combo = 1;
          syncHud(false);
        }
        audio.playStarMiss();
      },
      draw(context, entity, now) {
        const pulse = 1 + Math.sin(now * 0.008 + entity.colorPhase) * 0.08;
        context.save();
        context.translate(entity.x, entity.y);

        const glow = context.createRadialGradient(0, 0, entity.radius * 0.15, 0, 0, entity.radius * 1.9);
        glow.addColorStop(0, 'rgba(255, 236, 130, 0.72)');
        glow.addColorStop(0.5, 'rgba(255, 195, 64, 0.24)');
        glow.addColorStop(1, 'rgba(255, 195, 64, 0)');
        context.fillStyle = glow;
        context.beginPath();
        context.arc(0, 0, entity.radius * 1.9, 0, Math.PI * 2);
        context.fill();

        context.rotate(entity.rotation);
        context.scale(pulse, pulse);

        const fill = context.createLinearGradient(-entity.radius, -entity.radius, entity.radius, entity.radius);
        fill.addColorStop(0, '#fffbeb');
        fill.addColorStop(0.45, '#fde047');
        fill.addColorStop(1, '#f59e0b');
        drawFivePointStar(context, entity.radius, entity.radius * 0.46);
        context.fillStyle = fill;
        context.fill();
        context.lineWidth = 1.4;
        context.strokeStyle = '#ffffff';
        context.stroke();

        drawFivePointStar(context, entity.radius * 0.45, entity.radius * 0.22);
        context.fillStyle = 'rgba(255, 255, 255, 0.85)';
        context.fill();

        context.restore();
      },
    },

    meteor: {
      baseRadius: 21,
      speedMult: 1.14,
      hitScale: 0.83,
      onHit(entity) {
        if (state.invulnTimer > 0) {
          return false;
        }
        if (state.shieldActive) {
          state.shieldActive = false;
          state.invulnTimer = 0.6;
          state.shakeTimer = 0.22;
          state.shakeIntensity = 6.5;
          state.damageFlash = 0.55;
          state.damageFlashColor = 'cyan';
          state.spawnTimers.shieldCooldown = randomRange(16, 24);

          const midX = (state.ship.x + entity.x) * 0.5;
          const midY = (state.ship.y + entity.y) * 0.5;
          addRingParticle(state.ship.x, state.ship.y, '#22d3ee', state.ship.radius * 1.9);
          addParticles(midX, midY, 18, {
            speedMin: 60,
            speedMax: 220,
            sizeMin: 2.5,
            sizeMax: 5.5,
            lifeMin: 0.25,
            lifeMax: 0.55,
            colors: ['#a5f3fc', '#22d3ee', '#38bdf8', '#ffffff'],
            shape: 'spark',
          });
          addPopup(state.ship.x, state.ship.y - 34, 'ブロック！', '#67e8f9', 1.15);
          audio.playShieldBlock();
          syncHud(false);
          return true;
        }

        state.lives = Math.max(0, state.lives - 1);
        state.streak = 0;
        state.combo = 1;
        state.invulnTimer = 1.1;
        state.shakeTimer = 0.36;
        state.shakeIntensity = 12;
        state.damageFlash = 0.85;
        state.damageFlashColor = 'red';

        addParticles(entity.x, entity.y, 24, {
          speedMin: 55,
          speedMax: 245,
          sizeMin: 2.8,
          sizeMax: 6.5,
          lifeMin: 0.3,
          lifeMax: 0.68,
          colors: ['#fb923c', '#ef4444', '#fde047', '#7f1d1d'],
          shape: 'circle',
        });
        addRingParticle(entity.x, entity.y, '#f97316', entity.radius * 1.25);
        addPopup(state.ship.x, state.ship.y - 34, 'ダメージ！', '#fda4af', 1.12);
        audio.playMeteorHit();
        syncHud(false);

        if (state.lives <= 0) {
          triggerGameOver();
        }
        return true;
      },
      onMiss() {},
      draw(context, entity) {
        context.save();
        context.translate(entity.x, entity.y);

        const trail = context.createLinearGradient(0, -entity.radius * 2.4, 0, entity.radius * 0.4);
        trail.addColorStop(0, 'rgba(251, 146, 60, 0)');
        trail.addColorStop(0.55, 'rgba(249, 115, 22, 0.25)');
        trail.addColorStop(1, 'rgba(239, 68, 68, 0.5)');
        context.fillStyle = trail;
        context.beginPath();
        context.moveTo(-entity.radius * 0.72, 0);
        context.quadraticCurveTo(0, -entity.radius * 2.6, entity.radius * 0.72, 0);
        context.closePath();
        context.fill();

        context.rotate(entity.rotation);

        const verts = entity.vertices;
        context.beginPath();
        for (let i = 0; i < verts.length; i += 1) {
          const v = verts[i];
          if (i === 0) {
            context.moveTo(v.x, v.y);
          } else {
            context.lineTo(v.x, v.y);
          }
        }
        context.closePath();

        const rockGrad = context.createRadialGradient(
          -entity.radius * 0.25,
          -entity.radius * 0.25,
          entity.radius * 0.12,
          0,
          0,
          entity.radius * 1.15
        );
        rockGrad.addColorStop(0, '#5a323b');
        rockGrad.addColorStop(0.58, '#2d1c28');
        rockGrad.addColorStop(1, '#1a111a');
        context.fillStyle = rockGrad;
        context.fill();

        context.lineWidth = 2.2;
        context.strokeStyle = '#fb923c';
        context.stroke();

        const craters = entity.craters;
        for (let i = 0; i < craters.length; i += 1) {
          const crater = craters[i];
          context.beginPath();
          context.arc(crater.x, crater.y, crater.r, 0, Math.PI * 2);
          context.fillStyle = 'rgba(12, 8, 16, 0.52)';
          context.fill();
          context.lineWidth = 1;
          context.strokeStyle = 'rgba(251, 146, 60, 0.35)';
          context.stroke();
        }

        context.restore();
      },
    },

    shield: {
      baseRadius: 17,
      speedMult: 0.82,
      hitScale: 1.24,
      onHit(entity) {
        state.shieldActive = true;
        addRingParticle(entity.x, entity.y, '#22d3ee', entity.radius * 1.5);
        addParticles(entity.x, entity.y, 18, {
          speedMin: 45,
          speedMax: 180,
          sizeMin: 2.2,
          sizeMax: 4.8,
          lifeMin: 0.28,
          lifeMax: 0.58,
          colors: ['#cffafe', '#22d3ee', '#38bdf8', '#ffffff'],
          shape: 'spark',
        });
        addPopup(entity.x, entity.y - 12, 'シールド！', '#67e8f9', 1.16);
        audio.playShieldPickup();
        syncHud(false);
        return true;
      },
      onMiss() {
        state.spawnTimers.shieldCooldown = randomRange(14, 22);
      },
      draw(context, entity, now) {
        const pulse = 1 + Math.sin(now * 0.007 + entity.colorPhase) * 0.09;
        context.save();
        context.translate(entity.x, entity.y);

        const glow = context.createRadialGradient(0, 0, entity.radius * 0.2, 0, 0, entity.radius * 2.1);
        glow.addColorStop(0, 'rgba(34, 211, 238, 0.62)');
        glow.addColorStop(0.55, 'rgba(56, 189, 248, 0.22)');
        glow.addColorStop(1, 'rgba(56, 189, 248, 0)');
        context.fillStyle = glow;
        context.beginPath();
        context.arc(0, 0, entity.radius * 2.1, 0, Math.PI * 2);
        context.fill();

        context.save();
        context.rotate(entity.rotation);
        context.strokeStyle = 'rgba(103, 232, 249, 0.85)';
        context.lineWidth = 2;
        context.setLineDash([7, 6]);
        context.beginPath();
        context.arc(0, 0, entity.radius * 1.24, 0, Math.PI * 2);
        context.stroke();
        context.restore();

        context.scale(pulse, pulse);
        context.beginPath();
        for (let i = 0; i < 6; i += 1) {
          const angle = (i * Math.PI) / 3 - Math.PI / 2;
          const px = Math.cos(angle) * entity.radius * 0.92;
          const py = Math.sin(angle) * entity.radius * 0.92;
          if (i === 0) {
            context.moveTo(px, py);
          } else {
            context.lineTo(px, py);
          }
        }
        context.closePath();

        const hexGrad = context.createLinearGradient(0, -entity.radius, 0, entity.radius);
        hexGrad.addColorStop(0, '#ecfeff');
        hexGrad.addColorStop(0.5, '#22d3ee');
        hexGrad.addColorStop(1, '#0284c7');
        context.fillStyle = hexGrad;
        context.fill();
        context.lineWidth = 1.8;
        context.strokeStyle = '#ffffff';
        context.stroke();

        context.beginPath();
        context.moveTo(0, -entity.radius * 0.42);
        context.lineTo(entity.radius * 0.34, -entity.radius * 0.18);
        context.lineTo(entity.radius * 0.28, entity.radius * 0.24);
        context.lineTo(0, entity.radius * 0.45);
        context.lineTo(-entity.radius * 0.28, entity.radius * 0.24);
        context.lineTo(-entity.radius * 0.34, -entity.radius * 0.18);
        context.closePath();
        context.fillStyle = 'rgba(255, 255, 255, 0.85)';
        context.fill();

        context.restore();
      },
    },
  });

  function getSpeedMult() {
    return Math.min(2.6, 1 + state.elapsed * 0.016);
  }

  function getBaseFallSpeed() {
    return Math.max(155, viewport.viewH * 0.23) * getSpeedMult();
  }

  function createMeteorGeometry(radius) {
    const count = 9 + Math.floor(Math.random() * 4);
    const vertices = [];
    for (let i = 0; i < count; i += 1) {
      const angle = (i / count) * Math.PI * 2 + randomRange(-0.14, 0.14);
      const r = radius * randomRange(0.78, 1.14);
      vertices.push({
        x: Math.cos(angle) * r,
        y: Math.sin(angle) * r,
      });
    }
    const craters = [];
    const craterCount = 2 + Math.floor(Math.random() * 2);
    for (let i = 0; i < craterCount; i += 1) {
      const angle = (i / craterCount) * Math.PI * 2 + randomRange(-0.5, 0.5);
      const dist = radius * randomRange(0.2, 0.46);
      craters.push({
        x: Math.cos(angle) * dist,
        y: Math.sin(angle) * dist,
        r: radius * randomRange(0.14, 0.24),
      });
    }
    return { vertices, craters };
  }

  function hasWideEnoughGap(upperMeteors, candidateX, candidateR) {
    const intervals = [];
    for (let i = 0; i < upperMeteors.length; i += 1) {
      const m = upperMeteors[i];
      if (Math.abs(m.x - candidateX) < (m.radius + candidateR) * 0.92) {
        return false;
      }
      intervals.push({
        left: m.x - m.radius,
        right: m.x + m.radius,
      });
    }
    intervals.push({
      left: candidateX - candidateR,
      right: candidateX + candidateR,
    });
    intervals.sort(function (a, b) {
      return a.left - b.left;
    });

    const rightEdge = viewport.playLeft + viewport.playWidth;
    let cursor = viewport.playLeft;
    let maxGap = 0;
    for (let i = 0; i < intervals.length; i += 1) {
      const gap = intervals[i].left - cursor;
      if (gap > maxGap) {
        maxGap = gap;
      }
      if (intervals[i].right > cursor) {
        cursor = intervals[i].right;
      }
    }
    const tailGap = rightEdge - cursor;
    if (tailGap > maxGap) {
      maxGap = tailGap;
    }
    return maxGap > state.ship.width * 2.2;
  }

  function spawnStar() {
    const spec = ENTITY_SPECS.star;
    const radius = spec.baseRadius * clamp(viewport.playWidth / 440, 0.88, 1.08);
    const minX = viewport.playLeft + radius + 16;
    const maxX = viewport.playLeft + viewport.playWidth - radius - 16;

    let x = randomRange(minX, maxX);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const candidate = randomRange(minX, maxX);
      let blocked = false;
      for (let i = 0; i < state.entities.length; i += 1) {
        const e = state.entities[i];
        if (e.kind === 'meteor' && e.y < viewport.viewH * 0.22 && Math.abs(e.x - candidate) < e.radius + radius + 24) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        x = candidate;
        break;
      }
    }

    const driftLimit = Math.min(46, viewport.playWidth * 0.08);
    state.entities.push({
      kind: 'star',
      x,
      y: -radius - 10,
      vx: randomRange(-driftLimit, driftLimit),
      vy: getBaseFallSpeed() * spec.speedMult * randomRange(0.9, 1.12),
      radius,
      rotation: Math.random() * Math.PI * 2,
      rotSpeed: randomRange(-2.4, 2.4),
      colorPhase: Math.random() * Math.PI * 2,
    });
  }

  function spawnMeteor() {
    const spec = ENTITY_SPECS.meteor;
    const scale = clamp(viewport.playWidth / 440, 0.86, 1.12);
    const radius = spec.baseRadius * scale * randomRange(0.84, 1.28);
    const minX = viewport.playLeft + radius + 10;
    const maxX = viewport.playLeft + viewport.playWidth - radius - 10;

    const upperMeteors = [];
    for (let i = 0; i < state.entities.length; i += 1) {
      const e = state.entities[i];
      if (e.kind === 'meteor' && e.y < viewport.viewH * 0.28) {
        upperMeteors.push(e);
      }
    }

    let chosenX = null;
    for (let attempt = 0; attempt < 14; attempt += 1) {
      const candidateX = randomRange(minX, maxX);
      if (hasWideEnoughGap(upperMeteors, candidateX, radius)) {
        chosenX = candidateX;
        break;
      }
    }
    if (chosenX === null) {
      return false;
    }

    const geometry = createMeteorGeometry(radius);
    const maxDrift = Math.min(58, viewport.playWidth * 0.1) * Math.min(1.3, 0.5 + state.elapsed * 0.01);
    state.entities.push({
      kind: 'meteor',
      x: chosenX,
      y: -radius - 14,
      vx: randomRange(-maxDrift, maxDrift),
      vy: getBaseFallSpeed() * spec.speedMult * randomRange(0.92, 1.2),
      radius,
      rotation: Math.random() * Math.PI * 2,
      rotSpeed: randomRange(-2.8, 2.8),
      vertices: geometry.vertices,
      craters: geometry.craters,
    });
    return true;
  }

  function spawnShield() {
    const spec = ENTITY_SPECS.shield;
    const radius = spec.baseRadius * clamp(viewport.playWidth / 440, 0.9, 1.08);
    const minX = viewport.playLeft + radius + 20;
    const maxX = viewport.playLeft + viewport.playWidth - radius - 20;
    state.entities.push({
      kind: 'shield',
      x: randomRange(minX, maxX),
      y: -radius - 12,
      vx: randomRange(-24, 24),
      vy: getBaseFallSpeed() * spec.speedMult,
      radius,
      rotation: 0,
      rotSpeed: 1.9,
      colorPhase: Math.random() * Math.PI * 2,
    });
  }

  function hasShieldEntity() {
    for (let i = 0; i < state.entities.length; i += 1) {
      if (state.entities[i].kind === 'shield') {
        return true;
      }
    }
    return false;
  }

  function updateSpawners(dt) {
    state.spawnTimers.star -= dt;
    if (state.spawnTimers.star <= 0) {
      spawnStar();
      const baseInterval = Math.max(0.52, 1.04 - state.elapsed * 0.0055);
      state.spawnTimers.star = baseInterval * randomRange(0.84, 1.18);
    }

    state.spawnTimers.meteor -= dt;
    if (state.spawnTimers.meteor <= 0) {
      const spawned = spawnMeteor();
      if (spawned) {
        const baseInterval = Math.max(0.38, 1.24 / (1 + state.elapsed * 0.022));
        state.spawnTimers.meteor = baseInterval * randomRange(0.82, 1.18);
      } else {
        state.spawnTimers.meteor = 0.2;
      }
    }

    if (!state.shieldActive && !hasShieldEntity()) {
      state.spawnTimers.shieldCooldown -= dt;
      if (state.spawnTimers.shieldCooldown <= 0) {
        if (Math.random() < 0.34) {
          spawnShield();
          state.spawnTimers.shieldCooldown = randomRange(18, 25);
        } else {
          state.spawnTimers.shieldCooldown = 1.6;
        }
      }
    }
  }

  function updateShip(dt) {
    const prevX = state.ship.x;
    const moveDir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    const maxSpeed = viewport.playWidth * 1.15;

    if (moveDir !== 0) {
      input.pointerActive = false;
      state.ship.x = clampShipX(state.ship.x + moveDir * maxSpeed * dt);
      state.ship.vx = (state.ship.x - prevX) / Math.max(dt, 0.001);
    } else if (input.pointerActive) {
      const target = clampShipX(input.targetX);
      const blend = 1 - Math.exp(-26 * dt);
      state.ship.x = clampShipX(state.ship.x + (target - state.ship.x) * blend);
      state.ship.vx = (state.ship.x - prevX) / Math.max(dt, 0.001);
    } else {
      state.ship.vx *= Math.exp(-14 * dt);
    }

    const targetTilt = clamp(state.ship.vx / (maxSpeed * 1.1), -1, 1) * 0.25;
    state.ship.tilt += (targetTilt - state.ship.tilt) * Math.min(1, dt * 15);

    if (Math.random() < Math.min(0.85, dt * 42)) {
      const tailOffsetY = state.ship.height * 0.48;
      state.particles.push({
        x: state.ship.x + randomRange(-4, 4) - Math.sin(state.ship.tilt) * 8,
        y: state.ship.y + tailOffsetY,
        vx: -state.ship.vx * 0.08 + randomRange(-18, 18),
        vy: randomRange(90, 165),
        size: randomRange(2.2, 4.2),
        life: 0.22,
        maxLife: 0.22,
        color: Math.random() < 0.5 ? '#fb923c' : '#fde047',
        shape: 'circle',
      });
    }
  }

  function updateEntities(dt) {
    const leftBound = viewport.playLeft;
    const rightBound = viewport.playLeft + viewport.playWidth;

    for (let i = state.entities.length - 1; i >= 0; i -= 1) {
      const entity = state.entities[i];
      const spec = ENTITY_SPECS[entity.kind];
      entity.x += entity.vx * dt;
      entity.y += entity.vy * dt;
      entity.rotation += entity.rotSpeed * dt;

      if (entity.x - entity.radius < leftBound) {
        entity.x = leftBound + entity.radius;
        entity.vx = Math.abs(entity.vx);
      } else if (entity.x + entity.radius > rightBound) {
        entity.x = rightBound - entity.radius;
        entity.vx = -Math.abs(entity.vx);
      }

      if (entity.kind === 'star' && Math.random() < dt * 10) {
        state.particles.push({
          x: entity.x + randomRange(-5, 5),
          y: entity.y - entity.radius * 0.35,
          vx: randomRange(-16, 16),
          vy: randomRange(-30, -6),
          size: randomRange(1.4, 2.8),
          life: 0.28,
          maxLife: 0.28,
          color: '#fef08a',
          shape: 'circle',
        });
      }

      const dx = entity.x - state.ship.x;
      const dy = entity.y - state.ship.y;
      const hitDist = state.ship.radius * spec.hitScale + entity.radius * (entity.kind === 'meteor' ? 0.84 : 1);
      if (dx * dx + dy * dy <= hitDist * hitDist) {
        const consumed = spec.onHit(entity);
        if (consumed) {
          state.entities.splice(i, 1);
        }
        if (state.phase !== PHASE.PLAYING) {
          return;
        }
        continue;
      }

      if (entity.y - entity.radius > viewport.viewH + 24) {
        spec.onMiss(entity);
        state.entities.splice(i, 1);
      }
    }
  }

  function updateEffects(dt) {
    for (let i = state.particles.length - 1; i >= 0; i -= 1) {
      const p = state.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        state.particles.splice(i, 1);
        continue;
      }
      if (p.shape === 'ring') {
        p.size += dt * 115;
      } else {
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.vx *= Math.exp(-3.2 * dt);
        p.vy *= Math.exp(-2.4 * dt);
      }
    }

    for (let i = state.popups.length - 1; i >= 0; i -= 1) {
      const pop = state.popups[i];
      pop.life -= dt;
      if (pop.life <= 0) {
        state.popups.splice(i, 1);
        continue;
      }
      pop.y += pop.vy * dt;
      pop.vy *= Math.exp(-2.6 * dt);
    }

    if (state.invulnTimer > 0) {
      state.invulnTimer = Math.max(0, state.invulnTimer - dt);
    }
    if (state.shakeTimer > 0) {
      state.shakeTimer = Math.max(0, state.shakeTimer - dt);
    }
    if (state.damageFlash > 0) {
      state.damageFlash = Math.max(0, state.damageFlash - dt * 2.2);
    }
    if (state.levelBannerTimer > 0) {
      state.levelBannerTimer = Math.max(0, state.levelBannerTimer - dt);
    }
  }

  function updateBgStars(dt, scrollFactor) {
    const layerSpeeds = [0.045, 0.11, 0.22];
    for (let i = 0; i < state.bgStars.length; i += 1) {
      const s = state.bgStars[i];
      s.yNorm += layerSpeeds[s.layer] * scrollFactor * dt;
      if (s.yNorm > 1.02) {
        s.yNorm -= 1.04;
        s.xNorm = Math.random();
      }
    }
  }

  function update(dt) {
    if (state.phase === PHASE.PAUSED) {
      return;
    }

    state.animTime += dt * 1000;

    if (state.phase === PHASE.TITLE || state.phase === PHASE.GAMEOVER) {
      updateBgStars(dt, 0.38);
      updateEffects(dt);
      return;
    }

    state.elapsed += dt;
    const nextLevel = Math.floor(state.elapsed / LEVEL_DURATION) + 1;
    if (nextLevel > state.level) {
      state.level = nextLevel;
      state.levelBannerTimer = 2.0;
      audio.playLevelUp();
      addParticles(state.ship.x, state.ship.y - 16, 16, {
        speedMin: 50,
        speedMax: 185,
        sizeMin: 2.2,
        sizeMax: 4.5,
        lifeMin: 0.35,
        lifeMax: 0.65,
        colors: ['#c4b5fd', '#7dd3fc', '#fde047', '#ffffff'],
        shape: 'star',
      });
      syncHud(false);
    }

    updateBgStars(dt, getSpeedMult());
    updateShip(dt);
    updateSpawners(dt);
    updateEntities(dt);
    updateEffects(dt);
  }

  function drawBackground(now) {
    const w = viewport.viewW;
    const h = viewport.viewH;

    const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
    bgGrad.addColorStop(0, '#050816');
    bgGrad.addColorStop(0.55, '#0b122b');
    bgGrad.addColorStop(1, '#111838');
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    const breath = 0.85 + Math.sin(now * 0.0006) * 0.15;
    const nebA = ctx.createRadialGradient(w * 0.22, h * 0.24, 10, w * 0.22, h * 0.24, Math.max(w, h) * 0.48);
    nebA.addColorStop(0, 'rgba(99, 102, 241, ' + (0.14 * breath).toFixed(3) + ')');
    nebA.addColorStop(1, 'rgba(99, 102, 241, 0)');
    ctx.fillStyle = nebA;
    ctx.fillRect(0, 0, w, h);

    const nebB = ctx.createRadialGradient(w * 0.8, h * 0.72, 10, w * 0.8, h * 0.72, Math.max(w, h) * 0.44);
    nebB.addColorStop(0, 'rgba(14, 165, 233, ' + (0.12 * breath).toFixed(3) + ')');
    nebB.addColorStop(1, 'rgba(14, 165, 233, 0)');
    ctx.fillStyle = nebB;
    ctx.fillRect(0, 0, w, h);

    const speedMult = state.phase === PHASE.PLAYING ? getSpeedMult() : 0.4;
    const streakBoost = state.phase === PHASE.PLAYING && speedMult > 1.45 ? (speedMult - 1.45) * 6.5 : 0;

    for (let i = 0; i < state.bgStars.length; i += 1) {
      const s = state.bgStars[i];
      const sx = s.xNorm * w;
      const sy = s.yNorm * h;
      const twinkle = 0.72 + Math.sin(now * 0.0032 + s.twinklePhase) * 0.28;
      const alpha = s.alpha * twinkle;

      ctx.fillStyle = s.layer === 2
        ? 'rgba(219, 234, 254, ' + alpha.toFixed(3) + ')'
        : s.layer === 1
          ? 'rgba(191, 219, 254, ' + alpha.toFixed(3) + ')'
          : 'rgba(148, 163, 184, ' + alpha.toFixed(3) + ')';

      if (s.layer === 2 && streakBoost > 0.5) {
        ctx.fillRect(sx - s.size * 0.4, sy - streakBoost, s.size * 0.85, s.size + streakBoost);
      } else {
        ctx.beginPath();
        ctx.arc(sx, sy, s.size * 0.65, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (w > viewport.playWidth + 24) {
      const leftX = viewport.playLeft;
      const rightX = viewport.playLeft + viewport.playWidth;
      const borderGrad = ctx.createLinearGradient(0, 0, 0, h);
      borderGrad.addColorStop(0, 'rgba(56, 189, 248, 0.04)');
      borderGrad.addColorStop(0.5, 'rgba(56, 189, 248, 0.22)');
      borderGrad.addColorStop(1, 'rgba(56, 189, 248, 0.05)');
      ctx.strokeStyle = borderGrad;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(leftX, 0);
      ctx.lineTo(leftX, h);
      ctx.moveTo(rightX, 0);
      ctx.lineTo(rightX, h);
      ctx.stroke();
    }
  }

  function drawShip(now) {
    const ship = state.ship;
    const w = ship.width;
    const h = ship.height;

    ctx.save();
    ctx.translate(ship.x, ship.y);

    if (state.invulnTimer > 0) {
      ctx.globalAlpha = Math.sin(now * 0.038) > 0 ? 0.36 : 1;
    }

    ctx.rotate(ship.tilt);

    const flameFlicker = 0.88 + Math.sin(now * 0.045) * 0.14 + Math.sin(now * 0.113) * 0.07;
    const flameLen = h * 0.44 * flameFlicker;

    const outerFlame = ctx.createLinearGradient(0, h * 0.34, 0, h * 0.34 + flameLen);
    outerFlame.addColorStop(0, '#fff7ed');
    outerFlame.addColorStop(0.35, '#fb923c');
    outerFlame.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = outerFlame;
    ctx.beginPath();
    ctx.moveTo(-w * 0.2, h * 0.34);
    ctx.quadraticCurveTo(0, h * 0.38 + flameLen, w * 0.2, h * 0.34);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#fef9c3';
    ctx.beginPath();
    ctx.moveTo(-w * 0.1, h * 0.34);
    ctx.quadraticCurveTo(0, h * 0.34 + flameLen * 0.56, w * 0.1, h * 0.34);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#f43f5e';
    ctx.beginPath();
    ctx.moveTo(-w * 0.26, h * 0.06);
    ctx.lineTo(-w * 0.56, h * 0.36);
    ctx.lineTo(-w * 0.22, h * 0.3);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(w * 0.26, h * 0.06);
    ctx.lineTo(w * 0.56, h * 0.36);
    ctx.lineTo(w * 0.22, h * 0.3);
    ctx.closePath();
    ctx.fill();

    const bodyGrad = ctx.createLinearGradient(-w * 0.35, 0, w * 0.35, 0);
    bodyGrad.addColorStop(0, '#cbd5e1');
    bodyGrad.addColorStop(0.45, '#ffffff');
    bodyGrad.addColorStop(1, '#94a3b8');
    ctx.fillStyle = bodyGrad;
    ctx.beginPath();
    ctx.moveTo(0, -h * 0.54);
    ctx.bezierCurveTo(w * 0.34, -h * 0.22, w * 0.32, h * 0.18, w * 0.2, h * 0.36);
    ctx.lineTo(-w * 0.2, h * 0.36);
    ctx.bezierCurveTo(-w * 0.32, h * 0.18, -w * 0.34, -h * 0.22, 0, -h * 0.54);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#fb7185';
    ctx.beginPath();
    ctx.moveTo(0, -h * 0.54);
    ctx.quadraticCurveTo(w * 0.15, -h * 0.36, w * 0.16, -h * 0.28);
    ctx.lineTo(-w * 0.16, -h * 0.28);
    ctx.quadraticCurveTo(-w * 0.15, -h * 0.36, 0, -h * 0.54);
    ctx.closePath();
    ctx.fill();

    const cockpitGrad = ctx.createRadialGradient(-w * 0.04, -h * 0.1, 1, 0, -h * 0.06, w * 0.18);
    cockpitGrad.addColorStop(0, '#a5f3fc');
    cockpitGrad.addColorStop(0.6, '#0ea5e9');
    cockpitGrad.addColorStop(1, '#0369a1');
    ctx.fillStyle = cockpitGrad;
    ctx.beginPath();
    ctx.ellipse(0, -h * 0.06, w * 0.14, h * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = '#e0f2fe';
    ctx.stroke();

    ctx.fillStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.beginPath();
    ctx.ellipse(-w * 0.045, -h * 0.11, w * 0.04, h * 0.045, -0.4, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#334155';
    ctx.fillRect(-w * 0.16, h * 0.31, w * 0.32, h * 0.08);

    ctx.restore();

    if (state.shieldActive) {
      const auraR = Math.max(w, h) * 0.72;
      const pulse = 1 + Math.sin(now * 0.008) * 0.06;
      ctx.save();
      ctx.translate(ship.x, ship.y);

      const auraGrad = ctx.createRadialGradient(0, 0, auraR * 0.5, 0, 0, auraR * pulse);
      auraGrad.addColorStop(0, 'rgba(34, 211, 238, 0.04)');
      auraGrad.addColorStop(0.75, 'rgba(34, 211, 238, 0.18)');
      auraGrad.addColorStop(1, 'rgba(103, 232, 249, 0.52)');
      ctx.fillStyle = auraGrad;
      ctx.beginPath();
      ctx.arc(0, 0, auraR * pulse, 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(now * 0.0022);
      ctx.strokeStyle = 'rgba(103, 232, 249, 0.88)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(0, 0, auraR * pulse, 0, Math.PI * 1.45);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(224, 242, 254, 0.75)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, auraR * pulse, Math.PI * 1.65, Math.PI * 1.95);
      ctx.stroke();

      ctx.restore();
    }
  }

  function drawParticles() {
    for (let i = 0; i < state.particles.length; i += 1) {
      const p = state.particles[i];
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.save();
      ctx.globalAlpha = alpha;

      if (p.shape === 'ring') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.6 * alpha;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.shape === 'star') {
        ctx.translate(p.x, p.y);
        ctx.fillStyle = p.color;
        drawFivePointStar(ctx, p.size, p.size * 0.45);
        ctx.fill();
      } else if (p.shape === 'spark') {
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.atan2(p.vy, p.vx));
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size * 1.2, -p.size * 0.35, p.size * 2.4, p.size * 0.7);
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.4 + 0.6 * alpha), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  function drawPopups() {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < state.popups.length; i += 1) {
      const pop = state.popups[i];
      const progress = 1 - pop.life / pop.maxLife;
      const alpha = progress < 0.7 ? 1 : clamp(1 - (progress - 0.7) / 0.3, 0, 1);
      const popScale = progress < 0.14 ? 0.7 + (progress / 0.14) * 0.4 : 1.0 + Math.max(0, 0.1 - (progress - 0.14) * 0.5);
      const fontSize = Math.round(18 * pop.scale * popScale);

      ctx.globalAlpha = alpha;
      ctx.font = '800 ' + fontSize + 'px "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic UI", "Meiryo", system-ui, sans-serif';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(5, 8, 22, 0.85)';
      ctx.strokeText(pop.text, pop.x, pop.y);
      ctx.fillStyle = pop.color;
      ctx.fillText(pop.text, pop.x, pop.y);
    }
    ctx.restore();
  }

  function drawLevelBanner() {
    if (state.levelBannerTimer <= 0) {
      return;
    }
    const t = state.levelBannerTimer;
    const alpha = t > 1.7 ? (2.0 - t) / 0.3 : t < 0.45 ? t / 0.45 : 1;
    const centerX = viewport.playLeft + viewport.playWidth * 0.5;
    const bannerY = Math.max(96, viewport.viewH * 0.2);

    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 28px "Hiragino Kaku Gothic ProN", "Hiragino Sans", "Yu Gothic UI", "Meiryo", system-ui, sans-serif';
    ctx.shadowColor = 'rgba(125, 211, 252, 0.85)';
    ctx.shadowBlur = 18;
    ctx.lineWidth = 5;
    ctx.strokeStyle = 'rgba(5, 8, 22, 0.85)';
    const text = 'レベル ' + state.level + '！';
    ctx.strokeText(text, centerX, bannerY);
    ctx.fillStyle = '#fef08a';
    ctx.fillText(text, centerX, bannerY);
    ctx.restore();
  }

  function drawDamageFlash() {
    if (state.damageFlash <= 0) {
      return;
    }
    const w = viewport.viewW;
    const h = viewport.viewH;
    const rgb = state.damageFlashColor === 'cyan' ? '34, 211, 238' : '244, 63, 94';
    const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.22, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    grad.addColorStop(0, 'rgba(' + rgb + ', 0)');
    grad.addColorStop(1, 'rgba(' + rgb + ', ' + (state.damageFlash * 0.42).toFixed(3) + ')');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  }

  function render(now) {
    ctx.setTransform(viewport.dpr, 0, 0, viewport.dpr, 0, 0);
    drawBackground(now);

    ctx.save();
    if (state.shakeTimer > 0) {
      const mag = state.shakeIntensity * (state.shakeTimer / 0.36);
      const sx = (Math.random() - 0.5) * 2 * mag;
      const sy = (Math.random() - 0.5) * 2 * mag;
      ctx.translate(sx, sy);
    }

    for (let i = 0; i < state.entities.length; i += 1) {
      const entity = state.entities[i];
      ENTITY_SPECS[entity.kind].draw(ctx, entity, now);
    }

    if (state.phase === PHASE.PLAYING || state.phase === PHASE.PAUSED) {
      drawShip(now);
    }

    drawParticles();
    drawPopups();
    ctx.restore();

    drawLevelBanner();
    drawDamageFlash();
  }

  let lastFrameTime = performance.now();

  function loop(now) {
    const dt = Math.min(0.05, Math.max(0, (now - lastFrameTime) / 1000));
    lastFrameTime = now;
    update(dt);
    render(state.animTime);
    window.requestAnimationFrame(loop);
  }

  function startGame() {
    state.score = 0;
    state.isNewBest = false;
    state.lives = MAX_LIVES;
    state.streak = 0;
    state.combo = 1;
    state.level = 1;
    state.elapsed = 0;
    state.shieldActive = false;
    state.invulnTimer = 0;
    state.shakeTimer = 0;
    state.shakeIntensity = 0;
    state.damageFlash = 0;
    state.damageFlashColor = 'red';
    state.levelBannerTimer = 0;
    state.entities.length = 0;
    state.particles.length = 0;
    state.popups.length = 0;
    state.spawnTimers.star = 0.55;
    state.spawnTimers.meteor = 1.0;
    state.spawnTimers.shieldCooldown = randomRange(16, 24);

    resizeCanvas(true);
    state.ship.vx = 0;
    state.ship.tilt = 0;
    clearInputs();

    setPhase(PHASE.PLAYING);
    syncHud(false);
    lastFrameTime = performance.now();
  }

  function togglePause() {
    if (state.phase === PHASE.PLAYING) {
      audio.playUiClick();
      setPhase(PHASE.PAUSED);
    } else if (state.phase === PHASE.PAUSED) {
      audio.playUiClick();
      lastFrameTime = performance.now();
      setPhase(PHASE.PLAYING);
    }
  }

  function returnToTitle() {
    audio.playUiClick();
    state.entities.length = 0;
    state.particles.length = 0;
    state.popups.length = 0;
    state.levelBannerTimer = 0;
    state.damageFlash = 0;
    state.shakeTimer = 0;
    setPhase(PHASE.TITLE);
  }

  function toggleMute() {
    state.muted = !state.muted;
    writeMuted(state.muted);
    syncMuteUI();
    if (!state.muted) {
      audio.unlock();
      audio.playUiClick();
    }
  }

  function handleKeyDown(event) {
    audio.unlock();
    const code = event.code;

    if (code === 'ArrowLeft' || code === 'KeyA') {
      input.left = true;
      if (state.phase === PHASE.PLAYING) {
        event.preventDefault();
      }
      return;
    }

    if (code === 'ArrowRight' || code === 'KeyD') {
      input.right = true;
      if (state.phase === PHASE.PLAYING) {
        event.preventDefault();
      }
      return;
    }

    if (code === 'KeyP' || code === 'Escape') {
      if (event.repeat) {
        return;
      }
      if (state.phase === PHASE.PLAYING || state.phase === PHASE.PAUSED) {
        event.preventDefault();
        togglePause();
      }
      return;
    }

    if (code === 'Enter' || code === 'Space') {
      if (event.repeat || event.target instanceof HTMLButtonElement) {
        return;
      }
      if (state.phase === PHASE.TITLE || state.phase === PHASE.GAMEOVER) {
        event.preventDefault();
        audio.playUiClick();
        startGame();
      }
    }
  }

  function handleKeyUp(event) {
    const code = event.code;
    if (code === 'ArrowLeft' || code === 'KeyA') {
      input.left = false;
    } else if (code === 'ArrowRight' || code === 'KeyD') {
      input.right = false;
    }
  }

  function handlePointerDown(event) {
    if (event.pointerType === 'touch') {
      return;
    }
    audio.unlock();
    if (state.phase !== PHASE.PLAYING) {
      return;
    }
    input.pointerActive = true;
    input.pointerId = event.pointerId;
    input.targetX = clampShipX(event.clientX);
    try {
      dom.canvas.setPointerCapture(event.pointerId);
    } catch (_err) {}
  }

  function handlePointerMove(event) {
    if (event.pointerType === 'touch' || !input.pointerActive || event.pointerId !== input.pointerId) {
      return;
    }
    input.targetX = clampShipX(event.clientX);
  }

  function handlePointerEnd(event) {
    if (event.pointerType === 'touch') {
      return;
    }
    if (event.pointerId === input.pointerId) {
      input.pointerActive = false;
      input.pointerId = null;
    }
  }

  function handleTouchStart(event) {
    audio.unlock();
    if (state.phase !== PHASE.PLAYING) {
      return;
    }
    event.preventDefault();
    const touch = event.changedTouches[0];
    if (touch) {
      input.pointerActive = true;
      input.pointerId = 'touch-' + touch.identifier;
      input.targetX = clampShipX(touch.clientX);
    }
  }

  function handleTouchMove(event) {
    if (state.phase !== PHASE.PLAYING) {
      return;
    }
    event.preventDefault();
    for (let i = 0; i < event.changedTouches.length; i += 1) {
      const touch = event.changedTouches[i];
      if (input.pointerId === 'touch-' + touch.identifier || !input.pointerActive) {
        input.pointerActive = true;
        input.pointerId = 'touch-' + touch.identifier;
        input.targetX = clampShipX(touch.clientX);
        break;
      }
    }
  }

  function handleTouchEnd(event) {
    for (let i = 0; i < event.changedTouches.length; i += 1) {
      if (input.pointerId === 'touch-' + event.changedTouches[i].identifier) {
        input.pointerActive = false;
        input.pointerId = null;
        break;
      }
    }
  }

  dom.btnStart.addEventListener('click', function () {
    audio.unlock();
    audio.playUiClick();
    startGame();
  });

  dom.btnRetry.addEventListener('click', function () {
    audio.unlock();
    audio.playUiClick();
    startGame();
  });

  dom.btnPause.addEventListener('click', function () {
    audio.unlock();
    togglePause();
  });

  dom.btnResume.addEventListener('click', function () {
    audio.unlock();
    togglePause();
  });

  dom.btnToTitle.addEventListener('click', function () {
    audio.unlock();
    returnToTitle();
  });

  dom.btnGameoverTitle.addEventListener('click', function () {
    audio.unlock();
    returnToTitle();
  });

  dom.btnMute.addEventListener('click', function () {
    toggleMute();
  });

  window.addEventListener('keydown', handleKeyDown);
  window.addEventListener('keyup', handleKeyUp);
  window.addEventListener('blur', clearInputs);
  window.addEventListener('resize', function () {
    resizeCanvas(false);
  });

  document.addEventListener('visibilitychange', function () {
    if (document.hidden && state.phase === PHASE.PLAYING) {
      setPhase(PHASE.PAUSED);
    }
  });

  dom.canvas.addEventListener('pointerdown', handlePointerDown);
  dom.canvas.addEventListener('pointermove', handlePointerMove);
  dom.canvas.addEventListener('pointerup', handlePointerEnd);
  dom.canvas.addEventListener('pointercancel', handlePointerEnd);
  dom.canvas.addEventListener('touchstart', handleTouchStart, { passive: false });
  dom.canvas.addEventListener('touchmove', handleTouchMove, { passive: false });
  dom.canvas.addEventListener('touchend', handleTouchEnd);
  dom.canvas.addEventListener('touchcancel', handleTouchEnd);

  Object.defineProperty(window, '__game', {
    value: Object.defineProperties(
      {},
      {
        state: {
          get() {
            return state.phase;
          },
          enumerable: true,
        },
        score: {
          get() {
            return state.score;
          },
          enumerable: true,
        },
        lives: {
          get() {
            return state.lives;
          },
          enumerable: true,
        },
        level: {
          get() {
            return state.level;
          },
          enumerable: true,
        },
        combo: {
          get() {
            return state.combo;
          },
          enumerable: true,
        },
        start: {
          value: startGame,
          enumerable: true,
        },
      }
    ),
    writable: false,
    configurable: false,
    enumerable: true,
  });

  resizeCanvas(true);
  syncMuteUI();
  syncTitleBestUI();
  syncHud(false);
  applyPhaseToDOM(state.phase);
  window.requestAnimationFrame(loop);
})();
