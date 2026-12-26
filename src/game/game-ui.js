// PIRATE-FISH-R6-A：游戏 UI —— 开始界面、挑战 HUD、暂停面板与结算面板。
// 只用轻量 DOM/CSS 叠层，沿用现有绿色半透明 HUD 语言；不新增 3D 场景、依赖或 UI 框架。
// 本模块不改游戏状态：所有操作通过 actions 回调交回 main.js。

const SPECIES_TOTAL = 5;

export function formatSoundButton(state) {
  const enabled = Boolean(state?.enabled);
  return enabled ? '声音：开' : '声音：关';
}

export function formatChallengeClock(remainingSeconds) {
  const value = Number.isFinite(remainingSeconds) ? Math.max(0, remainingSeconds) : 0;
  const whole = Math.ceil(value - 1e-9);
  const minutes = Math.floor(whole / 60);
  const seconds = whole % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function formatStars(stars) {
  const count = Number.isInteger(stars) ? Math.max(0, Math.min(3, stars)) : 0;
  return ['☆', '☆', '☆'].map((empty, index) => (index < count ? '★' : empty)).join('');
}

export function formatMenuBest(best) {
  const score = Number.isFinite(best?.bestScore) ? best.bestScore : 0;
  if (!score) return '还没有挑战成绩，完成一次挑战会记录最高分。';
  const stars = formatStars(best?.bestStars);
  // 最快完成是与最高分独立的另一条记录；没有有效时间（从未记录或字段损坏）就不显示。
  const time = Number.isFinite(best?.bestTime) && best.bestTime > 0 ? ` · 最快完成 ${best.bestTime} 秒` : '';
  return `最高分 ${score} ${stars}${time}`;
}

function formatSeconds(value) {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(1)} 秒`;
}

// 结算面板的明细行（纯函数，便于单测）。
export function resultDetailRows(result) {
  if (!result) return [];
  const rows = [
    { label: '本局发现鱼种', value: `${result.discoveredCount}/${SPECIES_TOTAL}` },
    { label: '赶鱼入湾', value: result.herdSuccess ? '已完成' : '未完成' },
  ];
  if (result.success) {
    rows.push(
      { label: '完成耗时', value: formatSeconds(result.elapsed) },
      { label: '剩余时间奖励', value: `${result.timeBonus} 分（剩余 ${Math.floor(result.remaining ?? 0)} 秒 × 2）` },
    );
  } else {
    rows.push({ label: '未完成目标', value: result.failedGoalLabels?.join('、') || '—' });
  }
  return rows;
}

export function resultTitle(result) {
  if (!result) return '挑战结束';
  return result.success ? '挑战成功' : '挑战失败';
}

export function resultSubtitle(result) {
  if (!result) return '';
  return result.success
    ? '发现与赶鱼都完成了，海面记住了这次表现。'
    : '时间到了，还有主要目标没有完成——再来一次会更快。';
}

function $(selector) {
  return document.querySelector(selector);
}

export function createGameUI({ actions = {} } = {}) {
  const menu = $('#main-menu');
  const menuFree = $('#menu-free');
  const menuChallenge = $('#menu-challenge');
  const menuBest = $('#menu-best');
  const challengeHud = $('#challenge-hud');
  const timer = $('#challenge-timer');
  const score = $('#challenge-score');
  const species = $('#challenge-species');
  const herdLine = $('#challenge-herd');
  const goals = $('#challenge-goals');
  const pauseButton = $('#pause-button');
  const pausePanel = $('#pause-panel');
  const pauseResume = $('#pause-resume');
  const pauseRestart = $('#pause-restart');
  const pauseMenu = $('#pause-menu');
  const resultPanel = $('#result-panel');
  const resultTitleEl = $('#result-title');
  const resultSubtitleEl = $('#result-subtitle');
  const resultScoreEl = $('#result-score');
  const resultStarsEl = $('#result-stars');
  const resultDetailEl = $('#result-detail');
  const bestEl = $('#challenge-best');
  const resultAgain = $('#result-again');
  const resultFree = $('#result-free');
  const soundButtons = [
    $('#sound-toggle'),
    $('#menu-sound'),
    $('#pause-sound'),
    $('#result-sound'),
  ].filter(Boolean);

  const bind = (element, handler) => {
    if (!element || typeof handler !== 'function') return;
    element.addEventListener('click', event => {
      event.preventDefault();
      handler();
    });
  };
  bind(menuFree, () => actions.startFreeRoam?.());
  bind(menuChallenge, () => actions.startChallenge?.());
  bind(pauseButton, () => actions.pause?.());
  bind(pauseResume, () => actions.resume?.());
  bind(pauseRestart, () => actions.restart?.());
  bind(pauseMenu, () => actions.mainMenu?.());
  bind(resultAgain, () => actions.again?.());
  bind(resultFree, () => actions.freeRoam?.());
  for (const button of soundButtons) bind(button, () => actions.toggleSound?.());

  const last = { goals: '', detail: '', stars: -1, timer: '', score: -1, species: -1, herd: '', best: '', menuBest: '', resultPanelShown: false, soundText: '声音：关', soundOn: null };

  function setHidden(element, hidden) {
    if (element) element.hidden = Boolean(hidden);
  }

  function renderGoals(session) {
    if (!goals) return;
    const discovered = session.discovered.length >= 1;
    const herd = Boolean(session.herdSuccess);
    const key = `${discovered}-${herd}`;
    if (key === last.goals) return;
    last.goals = key;
    goals.textContent = '';
    for (const [done, text] of [[discovered, '发现至少一种鱼'], [herd, '赶鱼入湾']]) {
      const item = document.createElement('span');
      item.className = done ? 'goal is-done' : 'goal';
      item.textContent = `${done ? '✔' : '○'} ${text}`;
      goals.append(item);
    }
  }

  return {
    showMenu(best) {
      setHidden(menu, false);
      setHidden(pausePanel, true);
      setHidden(resultPanel, true);
      setHidden(challengeHud, true);
      const text = formatMenuBest(best);
      if (text !== last.menuBest) {
        last.menuBest = text;
        if (menuBest) menuBest.textContent = text;
      }
    },
    hideMenu() {
      setHidden(menu, true);
    },
    // 每帧刷新挑战 HUD；只写发生变化的文本，避免逐帧重建 DOM。
    update(session, best = null) {
      const challenge = session.state === 'challenge' || (session.state === 'paused' && session.mode === 'challenge') || (session.state === 'result' && session.mode === 'challenge');
      setHidden(challengeHud, !challenge);
      // 自由巡航与挑战进行中都显示暂停按钮；暂停面板自身的“继续”按钮负责恢复。
      const running = session.state === 'challenge' || session.state === 'freeRoam';
      setHidden(pauseButton, !running);
      if (challenge) {
        const clock = formatChallengeClock(session.remaining);
        if (clock !== last.timer) {
          last.timer = clock;
          if (timer) timer.textContent = clock;
          if (timer) timer.classList.toggle('is-low', session.remaining <= 30);
        }
        if (session.score !== last.score) {
          last.score = session.score;
          if (score) score.textContent = String(session.score);
        }
        if (session.discovered.length !== last.species) {
          last.species = session.discovered.length;
          if (species) species.textContent = String(session.discovered.length);
        }
        const herdText = session.herdSuccess ? '赶鱼已完成' : '赶鱼未完成';
        if (herdText !== last.herd) {
          last.herd = herdText;
          if (herdLine) herdLine.textContent = herdText;
          if (herdLine) herdLine.classList.toggle('is-done', Boolean(session.herdSuccess));
        }
        renderGoals(session);
      }
      setHidden(pausePanel, session.state !== 'paused');
      const showResult = session.state === 'result';
      setHidden(resultPanel, !showResult);
      if (showResult && !last.resultPanelShown && session.resultCard) {
        this.showResult(session.resultCard, best);
      }
      last.resultPanelShown = showResult;
    },
    showResult(result, best) {
      last.resultPanelShown = true;
      setHidden(pausePanel, true);
      setHidden(resultPanel, false);
      setHidden(challengeHud, false);
      if (resultTitleEl) resultTitleEl.textContent = resultTitle(result);
      if (resultSubtitleEl) resultSubtitleEl.textContent = resultSubtitle(result);
      if (resultScoreEl) resultScoreEl.textContent = String(result.score);
      if (resultStarsEl) {
        const stars = result.success ? result.stars : 0;
        if (stars !== last.stars) {
          last.stars = stars;
          resultStarsEl.textContent = formatStars(stars);
        }
        resultStarsEl.setAttribute('aria-label', `星级 ${stars}/3`);
      }
      if (resultDetailEl) {
        const rows = resultDetailRows(result);
        const key = rows.map(row => `${row.label}:${row.value}`).join('|');
        if (key !== last.detail) {
          last.detail = key;
          resultDetailEl.textContent = '';
          for (const row of rows) {
            const dt = document.createElement('dt');
            dt.textContent = row.label;
            const dd = document.createElement('dd');
            dd.textContent = row.value;
            resultDetailEl.append(dt, dd);
          }
        }
      }
      if (bestEl) {
        const text = formatMenuBest(best);
        if (text !== last.best) {
          last.best = text;
          bestEl.textContent = text;
        }
      }
      if (resultAgain) resultAgain.textContent = '再来一局';
    },
    isPausedPanelOpen() {
      return Boolean(pausePanel) && !pausePanel.hidden;
    },
    isResultPanelOpen() {
      return Boolean(resultPanel) && !resultPanel.hidden;
    },
    // R6-B：声音开关状态同步（所有入口共用同一状态；aria-pressed 与文案同步）。
    updateAudioState(state) {
      const enabled = Boolean(state?.enabled);
      const text = formatSoundButton(state);
      if (text !== last.soundText || enabled !== last.soundOn) {
        last.soundText = text;
        last.soundOn = enabled;
        for (const button of soundButtons) {
          button.textContent = text;
          button.setAttribute('aria-pressed', String(enabled));
          button.dataset.muted = String(!enabled);
          button.classList.toggle('is-on', enabled);
        }
      }
    },
    elements: { menu, challengeHud, pausePanel, resultPanel },
    dispose() {},
  };
}
