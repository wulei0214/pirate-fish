import './styles.css';

// 同时接住模块初始化（包括 WebGLRenderer）和异步资源/首帧渲染失败。
async function boot() {
  const loading = document.querySelector('#loading');
  try {
    const game = await import('./main.js');
    await game.ready;
    loading.hidden = true;
    document.querySelector('#app').inert = false;
    const menu = document.querySelector('#menu-career');
    (menu.closest('[hidden]') ? document.querySelector('#game-canvas') : menu).focus({ preventScroll: true });
  } catch (error) {
    console.error('海岛惊鱼启动失败', error);
    loading.hidden = true;
    document.querySelector('#startup-error').hidden = false;
    const retry = document.querySelector('#startup-retry');
    retry.addEventListener('click', () => location.reload());
    retry.focus();
  }
}

boot();
