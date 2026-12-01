/* 智慧务农主题：注入名称、logo、登录页首屏 */
(function () {
  'use strict';

  var TITLE = '智慧务农 · AI 知识库';
  var HERO_TITLE = '智慧务农 · AI 知识库';
  var HERO_SUB = '实验室自建 · 本地模型 · 数据不出机房';

  document.documentElement.classList.add('lab-theme');

  /* 标题 */
  function fixTitle() {
    if (document.title !== TITLE) document.title = TITLE;
  }
  fixTitle();

  /* favicon */
  function fixFavicon() {
    if (document.querySelector('link[data-lab-icon]')) return;
    var link = document.createElement('link');
    link.rel = 'icon';
    link.type = 'image/svg+xml';
    link.href = '/lab-theme/favicon.svg';
    link.setAttribute('data-lab-icon', '1');
    document.head.appendChild(link);
  }
  fixFavicon();

  /* 登录页首屏 */
  function decorateLogin() {
    var card = document.getElementById('auth-login-card');
    if (!card || document.getElementById('lab-hero')) return;
    if (!card.parentElement) return;

    var hero = document.createElement('div');
    hero.id = 'lab-hero';
    hero.innerHTML =
      '<img src="/lab-theme/logo.svg" alt="智慧务农">' +
      '<h1>' + HERO_TITLE + '</h1>' +
      '<p>' + HERO_SUB + '</p>';
    card.parentElement.insertBefore(hero, card);

    var nodes = card.querySelectorAll('div');
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.children.length === 0 && /Open WebUI/.test(n.textContent)) {
        n.textContent = '登录';
        n.style.fontSize = '18px';
        n.style.color = '#2d6a4f';
        n.style.letterSpacing = '.5px';
        break;
      }
    }
  }

  /* 侧边栏品牌文字与 logo */
  function decorateBrand() {
    var img = document.querySelectorAll(
      'img#logo, img[src*="/static/logo"], img[src*="logo.png"], img[src*="logo.svg"], img[src*="/static/favicon"]'
    );
    for (var i = 0; i < img.length; i++) {
      if (img[i].getAttribute('data-lab-logo')) continue;
      img[i].setAttribute('data-lab-logo', '1');
      img[i].src = '/lab-theme/logo.svg';
      img[i].style.objectFit = 'contain';
    }

    var candidates = document.querySelectorAll('span, div, h1');
    for (var j = 0; j < candidates.length; j++) {
      var el = candidates[j];
      if (el.children.length === 0 && el.textContent.trim() === 'Open WebUI') {
        el.textContent = '智慧务农 AI';
      }
    }
  }

  var scheduled = false;
  function run() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      try { fixTitle(); decorateLogin(); decorateBrand(); } catch (e) { /* 忽略 */ }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
  new MutationObserver(run).observe(document.documentElement, { childList: true, subtree: true });
})();
