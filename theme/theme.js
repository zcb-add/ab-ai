/* 智慧务农主题：注入名称、logo、登录页首屏、联网搜索常驻开关 */
(function () {
  'use strict';

  var TITLE = '智慧务农 · AI 知识库';
  var HERO_TITLE = '智慧务农 · AI 知识库';
  var HERO_SUB = '实验室自建 · 本地模型 · 数据不出机房';
  var COOKIE = 'lab_nosearch';
  var DATA_COOKIE = 'lab_data';

  document.documentElement.classList.add('lab-theme');

  /* ---------- 标题 / favicon ---------- */
  function fixTitle() {
    if (document.title !== TITLE) document.title = TITLE;
  }
  fixTitle();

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

  /* ---------- 登录页首屏 ---------- */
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

  /* ---------- 品牌文字与 logo ---------- */
  function decorateBrand() {
    var img = document.querySelectorAll(
      'img#logo, img[src*="/static/logo"], img[src*="logo.png"], img[src*="/static/favicon"]'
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

  /* ---------- 联网搜索 / 数据查询：常驻胶囊开关 ----------
   * 搜索默认开启（由网关给每个聊天请求注入 features.web_search=true）。
   * 点胶囊会写 cookie，网关据此决定是否注入。
   */
  function searchOff() {
    return ('; ' + document.cookie).indexOf('; ' + COOKIE + '=1') !== -1;
  }

  function setSearchOff(off) {
    document.cookie = COOKIE + '=' + (off ? '1' : '0') + '; path=/; max-age=31536000; SameSite=Lax';
  }

  /* 数据查询默认开启：这是实验室主要用途，默认就该查库。
     用户点胶囊写入 cookie lab_data=0 表示主动关闭。 */
  function dataOn() {
    return ('; ' + document.cookie).indexOf('; ' + DATA_COOKIE + '=0') === -1;
  }

  function setDataOn(on) {
    document.cookie = DATA_COOKIE + '=' + (on ? '1' : '0') + '; path=/; max-age=31536000; SameSite=Lax';
  }

  function paint(pill) {
    var off = searchOff();
    pill.textContent = off ? '联网搜索 已关' : '联网搜索 已开';
    pill.dataset.off = off ? '1' : '0';
    pill.title = off ? '点击开启：回答会自动检索网页并附来源' : '点击关闭：只用本地知识库和模型记忆';
  }

  function paintData(pill) {
    var on = dataOn();
    pill.textContent = on ? '数据查询 已开' : '数据查询 已关';
    pill.dataset.off = on ? '0' : '1';
    pill.title = on
      ? '点击关闭：不再查棉花性状数据库'
      : '点击开启：提问时自动查实验室棉花性状数据库（4 年 Excel）';
  }

  function mountSearchPill() {
    if (document.getElementById('lab-search-pill')) return;

    /* 输入框在 0.13 里是 contenteditable 的 div（tiptap），不是 textarea */
    var ta = document.querySelector('[contenteditable="true"], textarea');
    if (!ta) return;

    /* 从输入框往上找「有圆角、够宽」的容器，就是输入框外壳 */
    var box = ta;
    for (var i = 0; i < 6 && box && box.parentElement; i++) {
      var rect = box.getBoundingClientRect();
      var radius = parseFloat(getComputedStyle(box).borderTopLeftRadius) || 0;
      if (rect.width > 320 && radius >= 8) break;
      box = box.parentElement;
    }
    if (!box || !box.parentElement) return;

    var row = document.createElement('div');
    row.id = 'lab-search-row';

    var pill = document.createElement('button');
    pill.id = 'lab-search-pill';
    pill.type = 'button';
    pill.addEventListener('click', function () {
      setSearchOff(!searchOff());
      paint(pill);
    });
    paint(pill);

    var dataPill = document.createElement('button');
    dataPill.id = 'lab-data-pill';
    dataPill.type = 'button';
    dataPill.addEventListener('click', function () {
      setDataOn(!dataOn());
      paintData(dataPill);
    });
    paintData(dataPill);

    var hint = document.createElement('span');
    hint.id = 'lab-search-hint';
    hint.textContent = '联网搜索默认开；数据查询开启后才会查性状库';

    row.appendChild(pill);
    row.appendChild(dataPill);
    row.appendChild(hint);
    box.parentElement.insertBefore(row, box.nextSibling);
  }

  /* ---------- 调度 ---------- */
  var scheduled = false;
  function run() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(function () {
      scheduled = false;
      try {
        fixTitle();
        decorateLogin();
        decorateBrand();
        mountSearchPill();
      } catch (e) {
        /* 忽略 */
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run);
  } else {
    run();
  }
  new MutationObserver(run).observe(document.documentElement, { childList: true, subtree: true });
})();
