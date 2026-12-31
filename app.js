/* app.js —— 状态中心与全部视图渲染 / 事件绑定
 * 依赖：PJDB / PJPhoto / PJStats / PJCharts / PJBackup / PJSample
 */
(function (global) {
  'use strict';

  var DB = global.PJDB;
  var PH = global.PJPhoto;
  var ST = global.PJStats;
  var CH = global.PJCharts;
  var BK = global.PJBackup;
  var SAMPLE = global.PJSample;

  var TYPE_ORDER = ['water', 'fertilize', 'repot', 'prune', 'temp', 'note'];

  // 默认排序偏好：保存在 meta，随备份导出/导入
  var SORT_META_KEY = 'sortDefaults';
  var PLANT_SORT_MODES = ['name', 'created-desc', 'created-asc', 'potted-desc', 'potted-asc',
    'updated-desc', 'water-due', 'water-gap', 'location', 'logs-desc'];
  var LOC_SORT_MODES = ['name', 'created-desc', 'created-asc', 'updated-desc', 'due', 'plants-desc', 'env-desc'];
  var sortPrefs = { plant: 'name', location: 'name' };
  var sortPrefsLoaded = false;
  var defaultLocationApplied = false;
  var photoAuditDone = false;

  var nowDate = new Date();

  var state = {
    view: 'overview',
    plants: [],
    locations: [],
    cities: [],
    cityWeather: [],
    dailyEnv: [],
    logs: [],
    photos: [],
    photoById: {},
    locationById: {},
    cityById: {},
    envLatestByLoc: {},
    version: 0,
    storeMode: 'idb',
    currentPlantId: null,
    plantTab: 'timeline',
    filters: {
      search: '', locSearch: '', plant: 'all', location: 'all',
      plantSort: 'name', locSort: 'name',
      logPlant: 'all', logType: 'all', logRange: 'all', logLocation: 'all'
    },
    analysisPlant: 'all',
    locationTab: 'locations',
    cityTrendCity: '',
    cityTrendRange: '30',
    cityTrendOverlay: false,
    dataTab: 'storage',
    photoView: 'time',
    photoPlant: 'all',
    photoLocation: 'all',
    photoSel: {},
    photoLibKeys: [],
    heatYear: nowDate.getFullYear(),
    envLocation: '',
    envRange: '30',
    envCityOverlay: false,
    plantAnalysis: { lightRange: '30' },
    envMonth: { year: nowDate.getFullYear(), month: nowDate.getMonth() + 1 },
    pendingCover: null,
    pendingLogPhoto: null,
    lightbox: { list: [], index: 0, compare: false },
    confirmAction: null
  };

  /* ================= 工具 ================= */

  function $(id) { return document.getElementById(id); }
  function appNowIso() { return new Date().toISOString(); }

  function mk(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function clear(node) {
    if (!node) return;
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function localIso(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':00';
  }

  function timeOf(v) {
    var t = v ? Date.parse(v) : NaN;
    return isNaN(t) ? 0 : t;
  }

  function toLocalInput(v) {
    var d = v ? new Date(v) : new Date();
    if (isNaN(d.getTime())) d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function todayInput() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /* 精确到秒的本地时间戳：照片按真实上传时间排序 */
  function isoSeconds(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
  }

  function toast(msg, kind) {
    var host = $('toastHost');
    if (!host) return;
    var t = mk('div', 'toast' + (kind ? ' is-' + kind : ''), msg);
    host.appendChild(t);
    setTimeout(function () {
      t.style.transition = 'opacity .3s ease, transform .3s ease';
      t.style.opacity = '0';
      t.style.transform = 'translateY(8px)';
      setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, 320);
    }, 2600);
  }

  var openModals = 0;

  function openModal(id) {
    var m = $(id);
    if (!m) return;
    m.hidden = false;
    openModals += 1;
    document.body.style.overflow = 'hidden';
  }

  function closeModal(id) {
    var m = $(id);
    if (!m) return;
    m.hidden = true;
    openModals = Math.max(0, openModals - 1);
    if (!openModals) document.body.style.overflow = '';
  }

  function closeAllModals() {
    ['modalPlant', 'modalSplit', 'modalLog', 'modalRefLogs', 'modalPhoto', 'modalPhotoLink', 'modalLocation', 'modalLocTemp', 'modalEnv', 'modalLocationEnv', 'modalLightbox', 'modalConfirm', 'modalImportMode'].forEach(function (id) {
      var m = $(id);
      if (m && !m.hidden) m.hidden = true;
    });
    openModals = 0;
    document.body.style.overflow = '';
  }

  function confirmDialog(title, text, onOk, okText) {
    $('confirmTitle').textContent = title;
    $('confirmText').textContent = text;
    $('btnConfirmOk').textContent = okText || '确定';
    state.confirmAction = onOk;
    openModal('modalConfirm');
  }

  function plantName(id) {
    for (var i = 0; i < state.plants.length; i += 1) {
      if (state.plants[i].id === id) return state.plants[i].name;
    }
    return '未知植物';
  }

  function findPlant(id) {
    for (var i = 0; i < state.plants.length; i += 1) {
      if (state.plants[i].id === id) return state.plants[i];
    }
    return null;
  }

  function typeMeta(type) {
    return ST.TYPES[type] || { label: type, icon: '•', color: '#93A29D' };
  }

  function activePlants() {
    return state.plants.filter(function (p) { return !p.archived; });
  }

  /* ================= 地点辅助 ================= */

  function locationOfPlant(plant) {
    if (!plant) return null;
    return (plant.locationId && state.locationById[plant.locationId]) || null;
  }

  function locationLabel(plant) {
    var loc = locationOfPlant(plant);
    if (loc) return loc.name;
    return plant && plant.location ? plant.location : '';
  }

  function plantsInLocation(locationId) {
    return state.plants.filter(function (p) { return p.locationId === locationId; });
  }

  function locOptionItems() {
    return sortLocationList(state.locations, state.filters.locSort || 'name').map(function (l) {
      return { value: l.id, label: l.name };
    });
  }

  function locStats(location) {
    return ST.locationStats(location, state.plants, state.logs, null, state.envLatestByLoc);
  }

  /* ================= 每日环境辅助 ================= */

  function visibleDailyEnv() {
    var today = ST.dayKey(new Date());
    return state.dailyEnv.filter(function (e) { return e.day && e.day <= today; });
  }

  function latestVisibleEnvOf(locationId) {
    return ST.envLatest(visibleDailyEnv(), locationId);
  }

  function latestEnvOf(locationId) {
    return latestVisibleEnvOf(locationId);
  }

  // 只取「今天」这一天的环境；没有就返回 null（展示时留空白，不拿旧数据顶上）
  function todayEnvOf(locationId) {
    if (!locationId) return null;
    return envExistingDay(locationId, ST.dayKey(new Date()));
  }

  function fmtTemp(v) {
    if (v === null || v === undefined || v === '' || isNaN(v)) return '—';
    var n = Math.round(Number(v) * 10) / 10;
    return String(n);
  }

  /* ================= 温度舒适区间 / 近 7 天温度状态 ================= */

  function tempComfortRangeText(t) {
    if (!t || !t.comfort) return '—';
    return fmtTemp(t.comfort.min) + '–' + fmtTemp(t.comfort.max) + '℃';
  }

  function tempComfortLimitsText(t) {
    if (!t || !t.comfort) return '';
    return '舒适 ' + tempComfortRangeText(t) + '，红灯界限 <' +
      fmtTemp(t.comfort.alarmLow) + '℃ / ≥' + fmtTemp(t.comfort.alarmHigh) + '℃';
  }

  function tempStatusValue(t) {
    if (!t || t.level === 'unknown') return null;
    if (t.kind === 'cold-danger' || t.kind === 'cold-warn') return t.coldMin;
    if (t.kind === 'hot-warn' || t.kind === 'hot-danger') return t.heatMax;
    return t.current !== null && t.current !== undefined ? t.current : null;
  }

  function tempChipText(t) {
    if (!t || t.level === 'unknown') return '暂无温度';
    var v = tempStatusValue(t);
    return (v === null || v === undefined ? '—' : fmtTemp(v) + '℃') + ' ' + t.short;
  }

  function tempStatusPhrase(t) {
    if (!t || t.level === 'unknown') return '近 7 天暂无温度数据';
    var day = function (d) { return d ? ' ' + String(d).slice(5) : ''; };
    if (t.kind === 'cold-danger') {
      return '近 7 天最低 ' + fmtTemp(t.coldMin) + '℃' + day(t.coldMinDay) + '，低于 ' +
        fmtTemp(t.comfort.alarmLow) + '℃ · ' + t.label;
    }
    if (t.kind === 'cold-warn') {
      return '近 7 天最低 ' + fmtTemp(t.coldMin) + '℃' + day(t.coldMinDay) + '，低于舒适下限 ' +
        fmtTemp(t.comfort.min) + '℃ · ' + t.label;
    }
    if (t.kind === 'hot-warn' || t.kind === 'hot-danger') {
      var threshold = t.kind === 'hot-danger' ? t.heatAlarmAt : t.heatWarnAbove;
      var seasonName = (t.seasonLabel || '当前') + '高温阈值';
      if (t.heatTempKind === 'mean') {
        return '近 7 天日均温 ' + fmtTemp(t.heatMax) + '℃' + day(t.heatMaxDay) +
          (t.kind === 'hot-danger' ? '，达到' : '，高于') + seasonName + ' ' +
          fmtTemp(threshold) + '℃ · ' + t.label;
      }
      return '近 7 天持续最高温 ' + fmtTemp(t.heatMax) + '℃' + day(t.heatMaxDay) +
        (t.kind === 'hot-danger' ? '，达到' : '，高于') + seasonName + ' ' +
        fmtTemp(threshold) + '℃ · ' + t.label;
    }
    return '近 7 天最低 ' + fmtTemp(t.coldMin) + '℃' + day(t.coldMinDay) +
      ' / 最高 ' + fmtTemp(t.heatRawMax) + '℃' + day(t.heatRawMaxDay) + ' · ' + t.label;
  }

  function tempChipTitle(t) {
    if (!t) return '';
    if (t.level === 'unknown') return '温度状态：近 7 天暂无温度数据（' + tempComfortLimitsText(t) + '）';
    var parts = ['温度状态：' + t.label + (t.seasonLabel ? '（' + t.seasonLabel + '）' : '')];
    if (t.current !== null && t.current !== undefined) {
      parts.push((t.source === 'log' ? '最近测温 ' : '当前日均 ') + fmtTemp(t.current) + '℃' +
        (t.currentDay ? '（' + String(t.currentDay).slice(5) + '）' : ''));
    }
    parts.push('近 7 天最低 ' + fmtTemp(t.coldMin) + '℃（' + String(t.coldMinDay).slice(5) + '）');
    parts.push('日均温最高 ' + fmtTemp(t.heatMeanMax) + '℃（' + String(t.heatMeanMaxDay).slice(5) + '）');
    parts.push('最高温 ' + fmtTemp(t.heatRawMax) + '℃（' + String(t.heatRawMaxDay).slice(5) + '）');
    if (t.ignoredHighCount > 0) {
      parts.push('已忽略 ' + t.ignoredHighCount + ' 天短时高温（最高温−日均温 > 5℃）');
    }
    parts.push('舒适 ' + tempComfortRangeText(t) + '，低温红灯 <' + fmtTemp(t.comfort.alarmLow) + '℃');
    parts.push((t.seasonLabel || '当前') + '高温阈值 >' + fmtTemp(t.heatWarnAbove) + '℃ 黄灯 / ≥' +
      fmtTemp(t.heatAlarmAt) + '℃ 红灯（季节放宽 +' + fmtTemp(t.highBonus) + '℃）');
    return parts.join(' · ');
  }

  function tempFlagText(t) {
    if (!t || t.level === 'unknown' || t.level === 'ok') return '';
    if (t.kind === 'cold-danger') return '❄ 冻伤警报';
    if (t.kind === 'cold-warn') return '❄ 低温预警';
    if (t.kind === 'hot-warn') return '🔥 偏热预警';
    if (t.kind === 'hot-danger') return '🔥 高温警报';
    return '⚠ 温度预警';
  }

  function tempIssueTitle(t) {
    if (!t) return '';
    if (t.kind === 'cold-danger') return '温度一级警报：冻伤风险';
    if (t.kind === 'cold-warn') return '温度黄灯：低温不生长';
    if (t.kind === 'hot-warn') return '温度黄灯：偏热';
    if (t.kind === 'hot-danger') return '温度一级警报：高温不生长';
    return '温度状态';
  }

  function buildTempChip(t, extraClass) {
    var chip = mk('span', 'chip chip-temp is-' + (t.level || 'unknown') + (extraClass ? ' ' + extraClass : ''));
    chip.appendChild(mk('i', 'temp-dot'));
    chip.appendChild(document.createTextNode(tempChipText(t)));
    chip.title = tempChipTitle(t);
    return chip;
  }

  function weekdayName(day) {
    var d = new Date(String(day) + 'T12:00:00');
    if (isNaN(d.getTime())) return '';
    return '周' + '日一二三四五六'.charAt(d.getDay());
  }

  function envRangeText(env) {
    if (!env) return '';
    var high = typeof env.tempHigh === 'number' ? env.tempHigh : null;
    var low = typeof env.tempLow === 'number' ? env.tempLow : null;
    if (high === null && low === null) return '';
    return fmtTemp(low) + '°–' + fmtTemp(high) + '°';
  }

  // 地点环境三张图共用的顶部数据范围文本：YYYY/MM/DD – YYYY/MM/DD · 共 N 天
  function envDaysRangeText(days) {
    if (!days || !days.length) return '';
    var first = days[0] && days[0].day ? String(days[0].day).replace(/-/g, '/') : '';
    var last = days[days.length - 1] && days[days.length - 1].day ? String(days[days.length - 1].day).replace(/-/g, '/') : '';
    if (!first || !last) return '';
    if (first === last) return first + ' · 共 1 天';
    return first + ' – ' + last + ' · 共 ' + days.length + ' 天';
  }

  // 地点关联城市在某一天的天气记录（没有绑定城市或当天没记录时返回 null）
  function cityWeatherOn(locationId, day) {
    var loc = locationId ? state.locationById[locationId] : null;
    if (!loc || !loc.cityId || !day || !state.cityById[loc.cityId]) return null;
    for (var i = 0; i < state.cityWeather.length; i += 1) {
      var w = state.cityWeather[i];
      if (w && w.cityId === loc.cityId && w.day === day) return w;
    }
    return null;
  }

  // 城市天气摘要：天气状况 · 最低°–最高° · 均温
  function cityWeatherSummary(w) {
    if (!w) return '';
    var low = typeof w.low === 'number' && !isNaN(w.low) ? w.low : null;
    var high = typeof w.high === 'number' && !isNaN(w.high) ? w.high : null;
    var parts = [];
    if (w.weather) parts.push(String(w.weather));
    if (low !== null && high !== null) parts.push(fmtTemp(low) + '°–' + fmtTemp(high) + '°');
    else if (high !== null) parts.push('最高 ' + fmtTemp(high) + '°');
    else if (low !== null) parts.push('最低 ' + fmtTemp(low) + '°');
    var mean = null;
    if (low !== null && high !== null) mean = Math.round((low + high) / 2 * 10) / 10;
    else if (high !== null) mean = high;
    else if (low !== null) mean = low;
    if (mean !== null) parts.push('均温 ' + fmtTemp(mean) + '°C');
    return parts.join(' · ');
  }

  function levelMeta(key) {
    return ST.SUN_LEVELS[key] || null;
  }

  /* ================= 数据 ================= */

  function loadData() {
    return DB.dumpAll().then(function (data) {
      state.plants = (data.plants || []).slice();
      state.locations = (data.locations || []).slice();
      state.cities = (data.cities || []).slice();
      state.cityWeather = (data.cityWeather || []).slice();
      state.dailyEnv = (data.dailyEnv || []).slice();
      state.logs = (data.logs || []).slice();
      state.photos = (data.photos || []).slice();
      state.photoById = {};
      state.photos.forEach(function (p) { state.photoById[p.id] = p; });
      state.locationById = {};
      state.locations.forEach(function (l) { state.locationById[l.id] = l; });
      state.cityById = {};
      state.cities.forEach(function (c) { state.cityById[c.id] = c; });
      if (!defaultLocationApplied) {
        var defLoc = state.locations.filter(function (l) { return l.isDefault; })[0];
        if (defLoc) {
          state.envLocation = defLoc.id;
        }
        defaultLocationApplied = true;
      }
      if (!photoAuditDone) {
        photoAuditDone = true;
        var brokenPhotos = state.photos.filter(function (p) { return p && p.blobMissing; });
        if (brokenPhotos.length) {
          console.warn('[PJ] 检测到照片文件缺失:', brokenPhotos.map(function (p) {
            return { id: p.id, note: p.note, takenAt: p.takenAt, blobHash: p.blobHash };
          }));
          setTimeout(function () {
            toast('检测到 ' + brokenPhotos.length + ' 张照片文件缺失，点击缺失占位图可补回原图', 'warn');
          }, 600);
        }
      }
      state.envLatestByLoc = ST.latestEnvMap(visibleDailyEnv());
      state.version = DB.getVersion();
      state.plants.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh'); });
      state.locations.sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'zh'); });
      if (!sortPrefsLoaded) {
        sortPrefsLoaded = true;
        return DB.getMeta(SORT_META_KEY).then(function (prefs) {
          applySortPrefs(prefs);
          return data;
        }).catch(function () {
          applySortPrefs(null);
          return data;
        });
      }
      return data;
    });
  }

  function refresh() {
    return loadData().then(function () {
      renderAll();
    });
  }

  function statsOf(plant) {
    var s = ST.plantStats(plant, state.logs, null, state.envLatestByLoc);
    s.tempComfort = ST.tempComfortStatus(plant, state.dailyEnv, state.logs, null);
    return s;
  }

  /* ================= 导航 ================= */

  var VIEW_META = {
    overview: { title: '总览', sub: '今天也来看看你的植物们' },
    plants: { title: '我的植物', sub: '每一株都有自己的养护节奏' },
    locations: { title: '我的地点', sub: '给一个位置记温度，位置下的植物都会同步' },
    plant: { title: '植物详情', sub: '' },
    records: { title: '养护记录', sub: '浇水、施肥、换盆与温度都在这里' },
    analysis: { title: '养护分析', sub: '从记录里看出养护节奏' },
    data: { title: '数据管理', sub: '备份、迁移与存储状态' }
  };

  function setView(view) {
    state.view = view;
    var meta = VIEW_META[view] || VIEW_META.overview;
    $('viewTitle').textContent = meta.title;
    $('viewSub').textContent = meta.sub;

    var navKey = view === 'plant' ? 'plants' : view;
    Array.prototype.forEach.call(document.querySelectorAll('.nav-item, .tab-item'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-view') === navKey);
    });

    ['overview', 'plants', 'locations', 'plant', 'records', 'analysis', 'data'].forEach(function (v) {
      var node = $('view-' + v);
      if (node) node.classList.toggle('is-active', v === view);
    });

    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderAll();
  }

  function renderAll() {
    renderStorage();
    renderDataVersion();
    syncExportBadge();
    if (state.view === 'overview') renderOverview();
    else if (state.view === 'plants') renderPlants();
    else if (state.view === 'locations') {
      renderLocations();
      if (state.locationTab === 'cityWeather') renderCityWeather();
    }
    else if (state.view === 'plant') renderPlantDetail();
    else if (state.view === 'records') renderRecords();
    else if (state.view === 'analysis') renderAnalysis();
    else if (state.view === 'data') renderData();
    // 卡片渲染完再量一次，给被截断的地点名补上悬停提示
    syncEllipsisTitles();
  }

  // 顶部徽标：本机数据最后修改时间（空库 / 无时间信息单独提示）
  function renderDataVersion() {
    var node = $('dataVersion');
    if (!node) return;
    var hasData = state.plants.length || state.locations.length || state.dailyEnv.length || state.logs.length;
    node.title = '本机数据最后修改时间；数据格式 schema ' + BK.SCHEMA +
      '，可导入 schema 1–' + BK.SCHEMA + ' 的备份，更高版本会被拒绝';
    DB.getDataUpdatedAt().then(function (v) {
      var t = timeOf(v);
      if (!hasData) {
        node.textContent = '暂无数据';
        node.className = 'data-ver is-empty';
      } else if (t) {
        node.textContent = '数据 ' + ST.fmtDateTime(v);
        node.className = 'data-ver';
      } else {
        node.textContent = '数据时间未知';
        node.className = 'data-ver is-empty';
      }
    }).catch(function () {
      node.textContent = hasData ? '数据时间未知' : '暂无数据';
      node.className = 'data-ver is-empty';
    });
  }

  function renderStorage() {
    var mode = DB.getMode();
    state.storeMode = mode;
    $('storageMode').textContent = mode === 'idb' ? 'IndexedDB 本地存储' : 'localStorage 降级模式';
    $('storageDot').className = 'pulse-dot' + (mode === 'idb' ? '' : ' is-warn');
    DB.estimate().then(function (e) {
      var node = $('storageUsage');
      if (!node) return;
      if (e && e.usage) node.textContent = '已用 ' + PH.formatBytes(e.usage);
      else node.textContent = '照片 ' + state.photos.length + ' 张 · 记录 ' + state.logs.length + ' 条';
    });
  }

  /* ================= 总览 ================= */

  function renderOverview() {
    var ov = ST.overview(state.plants, state.logs, null, state.envLatestByLoc);
    var hour = new Date().getHours();
    var greet = hour < 6 ? '夜深了' : hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好';

    var dueWater = ov.dueList.filter(function (d) { return d.kind === 'water'; });
    var tempRisks = activePlants().map(function (p) {
      return { plant: p, stat: ST.tempComfortStatus(p, state.dailyEnv, state.logs, null) };
    }).filter(function (x) {
      return x.stat.level === 'warn' || x.stat.level === 'danger';
    });
    tempRisks.sort(function (a, b) {
      var rank = { danger: 2, warn: 1 };
      var d = (rank[b.stat.level] || 0) - (rank[a.stat.level] || 0);
      if (d) return d;
      return String(a.plant.name).localeCompare(String(b.plant.name), 'zh');
    });

    $('heroEyebrow').textContent = greet + ' · ' + ST.fmtDate(new Date());
    if (!ov.plantCount) {
      $('heroTitle').textContent = '先把你的第一盆植物记下来';
      $('heroDesc').textContent = '添加植物后，浇水、施肥、温度和照片都能逐条记录，分析会自动生成。';
    } else if (dueWater.length) {
      $('heroTitle').textContent = '有 ' + dueWater.length + ' 株植物该浇水了';
      $('heroDesc').textContent = '最近一次浇水距今天数已达到它们的提醒阈值，点开卡片就能一键补记。';
    } else if (tempRisks.length) {
      $('heroTitle').textContent = '有 ' + tempRisks.length + ' 株植物温度异常';
      $('heroDesc').textContent = '近 7 天环境温度超出了它们的舒适区间，请查看下方「温度预警」。';
    } else {
      $('heroTitle').textContent = '今天没有急事，安心赏叶';
      $('heroDesc').textContent = '在养 ' + ov.plantCount + ' 株植物，最近 7 天已记录 ' + ov.last7 + ' 次养护。';
    }

    var statHost = $('overviewStats');
    clear(statHost);
    [
      {
        k: '在养植物', v: ov.plantCount, u: '株', cls: 'accent',
        goTitle: '去我的植物（在养）',
        go: function () { resetPlantFilters(); setView('plants'); }
      },
      {
        k: '近30天浇水', v: ov.waterLast30, u: '次',
        goTitle: '查看近30天浇水记录',
        go: function () { goLogView('water', '30'); }
      },
      {
        k: '待浇水', v: dueWater.length, u: '株', cls: dueWater.length ? 'warn' : '',
        goTitle: '查看需要浇水的植物',
        go: function () {
          resetPlantFilters();
          state.filters.plant = 'due';
          if ($('plantFilter')) $('plantFilter').value = 'due';
          setView('plants');
        }
      },
      {
        k: '近7天记录', v: ov.last7, u: '条',
        goTitle: '查看近7天记录',
        go: function () { goLogView('all', '7'); }
      }
    ].forEach(function (s) { statHost.appendChild(statCard(s)); });

    var dueHost = $('overviewDue');
    clear(dueHost);
    if (!ov.dueList.length) {
      dueHost.appendChild(mk('p', 'hint', ov.plantCount ? '所有植物都在节奏内，暂时没有需要处理的。' : '添加植物后，这里会提醒你哪株该浇水、哪株该施肥。'));
    } else {
      ov.dueList.slice(0, 6).forEach(function (entry) {
        dueHost.appendChild(dueItem(entry));
      });
    }

    // 温度预警：黄灯 / 红灯植物单独列出，点击进入植物详情
    var tempPanel = $('overviewTempPanel');
    var tempHost = $('overviewTemp');
    if (tempPanel && tempHost) {
      clear(tempHost);
      if (!tempRisks.length) {
        tempPanel.hidden = true;
      } else {
        tempPanel.hidden = false;
        var dangerCount = tempRisks.filter(function (x) { return x.stat.level === 'danger'; }).length;
        var tempSub = $('overviewTempSub');
        if (tempSub) {
          tempSub.textContent = '共 ' + tempRisks.length + ' 株温度异常' +
            (dangerCount ? '（红灯 ' + dangerCount + ' 株）' : '') +
            ' · 按近 7 天环境最低 / 最高温与植物舒适区间对比';
        }
        tempRisks.slice(0, 6).forEach(function (entry) {
          var stat = entry.stat;
          var item = mk('div', 'due-item temp-due ' + (stat.level === 'danger' ? 'is-overdue' : 'is-due'));
          item.appendChild(mk('span', 'dot'));
          var txt = mk('div', 'txt');
          txt.appendChild(mk('strong', null, entry.plant.name));
          var locName = locationLabel(entry.plant);
          txt.appendChild(mk('span', null, (locName ? locName + ' · ' : '') + tempStatusPhrase(stat)));
          item.appendChild(txt);
          item.title = tempChipTitle(stat);
          item.addEventListener('click', function () { openPlant(entry.plant.id); });
          tempHost.appendChild(item);
        });
      }
    }

    var locHost = $('overviewLocations');
    if (locHost) {
      clear(locHost);
      var locDue = ST.locationDueList(state.locations, state.plants, state.logs, null, state.envLatestByLoc);
      var dueMap = {};
      locDue.forEach(function (d) { dueMap[d.location.id] = d; });
      var sortedLocs = sortLocationList(state.locations, state.filters.locSort || 'name');
      if (!sortedLocs.length) {
        locHost.appendChild(mk('p', 'hint', '还没有地点。给植物选好地点后，就能一次给整个位置记温度。'));
      } else {
        sortedLocs.slice(0, 4).forEach(function (loc) {
          locHost.appendChild(locationQuickItem(loc, dueMap[loc.id]));
        });
      }
    }

    var grid = $('overviewPlants');
    clear(grid);
    $('overviewPlantsSub').textContent = '共 ' + ov.plantCount + ' 株' + (ov.archivedCount ? '（另有 ' + ov.archivedCount + ' 株已归档）' : '');
    var plants = sortPlantList(activePlants(), state.filters.plantSort || 'name').slice(0, 8);
    if (!plants.length) {
      var box = mk('div', 'empty');
      box.appendChild(mk('div', 'empty-art', '🌱'));
      box.appendChild(mk('h3', null, '还没有植物档案'));
      box.appendChild(mk('p', null, '添加第一株植物，或先载入示例数据看看效果。'));
      var acts = mk('div', 'empty-actions');
      var b1 = mk('button', 'btn btn-primary', '+ 添加植物');
      b1.type = 'button';
      b1.addEventListener('click', function () { openPlantModal(null); });
      var b2 = mk('button', 'btn btn-ghost', '载入示例数据');
      b2.type = 'button';
      b2.addEventListener('click', doLoadSample);
      acts.appendChild(b1);
      acts.appendChild(b2);
      box.appendChild(acts);
      box.style.gridColumn = '1 / -1';
      grid.appendChild(box);
    } else {
      plants.forEach(function (p) { grid.appendChild(plantCard(p)); });
    }

    var feed = $('overviewFeed');
    clear(feed);
    var sortedLogs = state.logs.slice().sort(function (a, b) {
      return new Date(b.at) - new Date(a.at);
    });
    var recentGroups = groupLogs(sortedLogs).slice(0, 6);
    if (!recentGroups.length) {
      feed.appendChild(mk('p', 'hint', '还没有养护记录，点右上角「记一笔」开始。'));
    } else {
      recentGroups.forEach(function (g) {
        feed.appendChild(g.isGroup ? feedGroupItem(g.logs) : feedItem(g.logs[0]));
      });
    }
  }

  function statCard(s) {
    var card = mk('div', 'stat-card' + (s.cls ? ' ' + s.cls : '') + (s.go ? ' is-link' : ''));
    card.appendChild(mk('span', 'k', s.k));
    var v = mk('span', 'v', String(s.v));
    if (s.u) v.appendChild(mk('span', 'u', s.u));
    card.appendChild(v);

    if (s.go) {
      card.appendChild(mk('span', 'stat-go', '→'));
      card.setAttribute('role', 'button');
      card.setAttribute('tabindex', '0');
      card.title = s.goTitle || ('去' + s.k);
      card.setAttribute('aria-label', (s.goTitle || ('去' + s.k)) + '：' + s.k + ' ' + s.v + (s.u || ''));
      var fire = function (ev) {
        if (ev.type === 'keydown' && ev.key !== 'Enter' && ev.key !== ' ') return;
        ev.preventDefault();
        s.go();
      };
      card.addEventListener('click', fire);
      card.addEventListener('keydown', fire);
    }

    return card;
  }

  /* ---------- 养护周期：展示文案 ---------- */

  function daysRangeText(min, max) {
    var lo = (min === null || min === undefined) ? max : min;
    var hi = (max === null || max === undefined) ? min : max;
    if (lo === null || lo === undefined) return '';
    if (lo === hi) return lo + ' 天';
    return lo + '–' + hi + ' 天';
  }

  function bandCondText(band) {
    var lo = band.tempMin === null || band.tempMin === undefined ? null : band.tempMin;
    var hi = band.tempMax === null || band.tempMax === undefined ? null : band.tempMax;
    if (lo !== null && hi !== null) return lo + '–' + hi + '℃';
    if (lo !== null) return '≥' + lo + '℃';
    if (hi !== null) return '<' + hi + '℃';
    return '任意温度';
  }

  function ruleBandText(rule) {
    var bands = rule && Array.isArray(rule.bands) ? rule.bands : [];
    if (!bands.length) return '';
    return bands.map(function (b) {
      return bandCondText(b) + ' → ' + (daysRangeText(b.minDays, b.maxDays) || '—');
    }).join('；');
  }

  function planBandText(plan) {
    if (!plan || plan.scoped !== 'band') return '';
    return bandCondText({ tempMin: plan.bandTempMin, tempMax: plan.bandTempMax });
  }

  function planHintText(plan) {
    if (!plan) return '';
    if (plan.scoped === 'avg') return '历史平均 ' + plan.trigger + ' 天';
    var parts = [];
    var band = planBandText(plan);
    if (band) parts.push('命中 ' + band);
    parts.push('阈值 ' + plan.trigger + ' 天');
    parts.push('区间 ' + daysRangeText(plan.minDays, plan.maxDays));
    if (plan.temp !== null && plan.temp !== undefined) {
      parts.push(fmtTemp(plan.temp) + '℃' + (plan.tempSource === 'log' ? '（测温）' : ''));
    }
    if (plan.crossBands) {
      parts.push('高 ' + fmtTemp(plan.crossBands.highTemp) + '℃ / 低 ' +
        fmtTemp(plan.crossBands.lowTemp) + '℃ 跨 2 档，阈值已取平均');
    }
    return parts.join(' · ');
  }

  /* 植物卡片周期胶囊的悬停提示：只说明命中档与当前温度，外观不变 */
  function cardBandHint(plan) {
    if (!plan || plan.scoped !== 'band') return '';
    var band = planBandText(plan);
    if (!band) return '';

    var parts = ['命中 ' + band + ' 档'];
    if (plan.temp !== null && plan.temp !== undefined) {
      parts.push('当前 ' + fmtTemp(plan.temp) + '℃' + (plan.tempSource === 'log' ? '（测温）' : ''));
    }
    if (plan.crossBands) parts.push('高低温跨 2 档，阈值已取平均');
    return parts.join(' · ');
  }

  function statusLabel(status) {
    if (status === 'overdue') return '已逾期';
    if (status === 'due') return '该提醒';
    if (status === 'ok') return '周期内';
    return '无记录';
  }

  function dueItem(entry) {
    var isOver = entry.stats[entry.kind === 'water' ? 'waterStatus' : 'fertStatus'] === 'overdue';
    var item = mk('div', 'due-item ' + (isOver ? 'is-overdue' : 'is-due'));
    item.appendChild(mk('span', 'dot'));
    var txt = mk('div', 'txt');
    txt.appendChild(mk('strong', null, entry.plant.name));
    var days = entry.stats[entry.kind === 'water' ? 'daysSinceWater' : 'daysSinceFert'];
    var plan = entry.stats[entry.kind === 'water' ? 'waterPlan' : 'fertPlan'];
    var label = entry.kind === 'water' ? '浇水' : '施肥';
    var loc = locationLabel(entry.plant);
    var detail = days === null
      ? '还没有' + label + '记录'
      : '距上次' + label + ' ' + days + ' 天 · ' + planHintText(plan);
    txt.appendChild(mk('span', null, (loc ? loc + ' · ' : '') + detail));
    item.appendChild(txt);
    item.addEventListener('click', function () { openPlant(entry.plant.id); });
    return item;
  }

  function locationQuickItem(loc, due) {
    var s = locStats(loc);
    var item = mk('div', 'due-item' + (due ? ' is-due' : ''));
    item.appendChild(mk('span', 'dot'));
    var txt = mk('div', 'txt');
    txt.appendChild(mk('strong', null, loc.name));
    var parts = [s.plantCount + ' 株'];
    var env = todayEnvOf(loc.id);
    if (env) {
      var todayBits = [];
      var todayRange = envRangeText(env);
      if (todayRange) todayBits.push(todayRange);
      var todaySun = ST.sunHours(env);
      if (todaySun) todayBits.push('☀ ' + todaySun + 'h');
      parts.push('今日' + (todayBits.length ? ' ' + todayBits.join(' · ') : '环境已记录'));
    } else {
      parts.push('今日环境未记录');
    }
    if (due) parts.push(due.dueCount + ' 株该浇水');
    txt.appendChild(mk('span', null, parts.join(' · ')));
    item.appendChild(txt);
    item.addEventListener('click', function () { setView('locations'); });
    return item;
  }

  function plantCard(plant) {
    var stats = statsOf(plant);
    var tempStat = stats.tempComfort;
    var card = mk('div', 'plant-card');
    card.addEventListener('click', function () { openPlant(plant.id); });

    var cover = mk('div', 'plant-cover');
    var photo = state.photoById[plant.coverPhotoId];
    if (photo) {
      var img = mk('img');
      img.src = PH.urlOfPhoto(photo);
      img.alt = plant.name;
      img.loading = 'lazy';
      cover.appendChild(img);
    } else {
      cover.appendChild(mk('div', 'cover-fallback', '🪴'));
    }

    var badge = badgeFor(stats);
    var badgeEl = mk('span', 'plant-badge' + (badge.cls ? ' ' + badge.cls : ''), badge.text);
    if (badge.title) badgeEl.title = badge.title;

    // 温度状态：只显示当前状态对应的一个圆点（绿/黄/红）+ 浇水/施肥徽标，统一固定在照片右上角
    var topTags = mk('div', 'plant-top-tags');
    if (tempStat && tempStat.level !== 'unknown') {
      var tempLamp = mk('span', 'temp-lamp is-' + tempStat.level);
      tempLamp.title = tempChipTitle(tempStat);
      tempLamp.setAttribute('role', 'img');
      tempLamp.setAttribute('aria-label', '温度状态：' + tempStat.label);
      topTags.appendChild(tempLamp);
    }
    topTags.appendChild(badgeEl);
    if (!plant.archived && tempStat && (tempStat.level === 'warn' || tempStat.level === 'danger')) {
      card.classList.add(tempStat.level === 'danger' ? 'is-temp-danger' : 'is-temp-warn');
    }
    cover.appendChild(topTags);
    card.appendChild(cover);

    var body = mk('div', 'plant-body');
    body.appendChild(mk('h4', null, plant.name));
    body.appendChild(mk('p', 'species', plant.species || '未填写品种'));
    /* 两行两枚：第一行地点 + 光照需求，第二行浇水 + 施肥 */
    var meta = mk('div', 'plant-meta');
    var topRow = mk('div', 'meta-row');
    var bottomRow = mk('div', 'meta-row');

    var locName = locationLabel(plant);
    if (locName) topRow.appendChild(mk('span', 'chip muted is-shrink', locName));

    var lightText = ST.lightShortText(plant);
    // 光照胶囊不参与收缩：卡宽不够时优先压缩地点名，保证时长数字完整
    if (lightText) topRow.appendChild(mk('span', 'chip light', '☀️ ' + lightText));

    var waterChip = null;
    if (stats.waterPlan.scoped !== 'avg') {
      waterChip = mk('span', 'chip blue', '💧 ' + daysRangeText(stats.waterPlan.minDays, stats.waterPlan.maxDays));
    } else if (stats.waterCount) {
      waterChip = mk('span', 'chip blue', '💧 约 ' + stats.avgWater + ' 天');
    }
    var waterHint = cardBandHint(stats.waterPlan);
    if (waterChip && waterHint) waterChip.setAttribute('data-band-hint', waterHint);
    if (waterChip) bottomRow.appendChild(waterChip);

    var fertChip = null;
    if (stats.fertPlan.scoped !== 'avg') {
      fertChip = mk('span', 'chip warn', '🌱 ' + daysRangeText(stats.fertPlan.minDays, stats.fertPlan.maxDays));
    } else if (stats.fertCount) {
      fertChip = mk('span', 'chip warn', '🌱 约 ' + stats.avgFert + ' 天');
    }
    var fertHint = cardBandHint(stats.fertPlan);
    if (fertChip && fertHint) fertChip.setAttribute('data-band-hint', fertHint);
    if (fertChip) bottomRow.appendChild(fertChip);
    if (!stats.logCount) bottomRow.appendChild(mk('span', 'chip muted', '暂无记录'));

    // 空行不插入，避免留下多余间距导致卡片高低不一
    if (topRow.childNodes.length) meta.appendChild(topRow);
    if (bottomRow.childNodes.length) meta.appendChild(bottomRow);
    if (meta.childNodes.length) body.appendChild(meta);
    card.appendChild(body);
    return card;
  }

  /* 统一的胶囊悬停提示：截断时显示完整文字，命中温度档时补档位说明
   * 两者都没有就不加 title，避免无关提示
   */
  function syncEllipsisTitles(scope) {
    var root = scope || document;
    if (!root.querySelectorAll) return;
    Array.prototype.forEach.call(root.querySelectorAll('.plant-meta .chip'), function (el) {
      if (el.classList.contains('chip-temp')) return; // 温度胶囊使用自己的完整提示
      var text = (el.textContent || '').trim();
      var hint = el.getAttribute('data-band-hint') || '';
      var truncated = el.scrollWidth > el.clientWidth + 1;
      var title = [truncated ? text : '', hint].filter(Boolean).join(' · ');
      if (title) el.title = title;
      else el.removeAttribute('title');
    });
  }

  function badgeFor(stats) {
    // 徽标只看浇水与施肥，和总览待办、植物页筛选、地点提醒保持一致；
    // 换盆 / 修剪没有可配置的周期规则，只记录、不提醒
    var types = [
      { statusKey: 'waterStatus', label: '浇水' },
      { statusKey: 'fertStatus', label: '施肥' }
    ];

    var allNone = true;
    var hasOverdue = false;
    var due = [];
    types.forEach(function (t) {
      var status = stats[t.statusKey];
      if (status !== 'none') allNone = false;
      if (status === 'overdue' || status === 'due') {
        due.push({ label: t.label, overdue: status === 'overdue' });
        if (status === 'overdue') hasOverdue = true;
      }
    });

    if (allNone) {
      return { cls: '', text: '待记录', title: '还没有养护记录，先记一次浇水吧' };
    }

    if (due.length) {
      var prefix = hasOverdue ? '需' : '该';
      var labels = due.map(function (d) { return d.label; });
      var text;
      if (labels.length === 1) {
        text = prefix + labels[0] + (hasOverdue ? '' : '了');
      } else if (labels.length === 2) {
        text = prefix + labels.join('·');
      } else {
        text = prefix + labels.slice(0, 2).join('·') + '等' + labels.length + '项';
      }
      return {
        cls: hasOverdue ? 'is-overdue' : 'is-due',
        text: text,
        title: due.map(function (d) { return (d.overdue ? '逾期：' : '到期：') + d.label; }).join('；')
      };
    }

    var okText = '各项养护都在节奏内';
    if (stats.daysSinceWater !== null) {
      okText = stats.daysSinceWater === 0 ? '今天已浇' : stats.daysSinceWater + ' 天前浇水';
    } else if (stats.daysSinceFert !== null) {
      okText = stats.daysSinceFert === 0 ? '今天已施肥' : stats.daysSinceFert + ' 天前施肥';
    }
    return { cls: 'is-ok', text: okText, title: '各项养护都在节奏内' };
  }

  function feedItem(log) {
    var meta = typeMeta(log.type);
    var row = mk('div', 'feed-item');
    row.appendChild(mk('div', 'feed-icon log-icon ' + log.type, meta.icon));
    var main = mk('div', 'feed-main');
    main.appendChild(mk('strong', null, plantName(log.plantId) + ' · ' + meta.label));
    if (log.note) main.appendChild(mk('span', null, ' ' + log.note));
    else if (log.value !== null && log.value !== undefined && meta.unit) main.appendChild(mk('span', null, ' ' + log.value + ' ' + meta.unit));
    row.appendChild(main);
    row.appendChild(mk('span', 'feed-time', ST.relativeDay(log.at) + ' ' + ST.fmtDateTime(log.at).slice(11)));
    return row;
  }

  /* ================= 卡片排序 ================= */

  function applySortPrefs(prefs) {
    var next = { plant: 'name', location: 'name' };
    if (prefs && typeof prefs === 'object') {
      if (PLANT_SORT_MODES.indexOf(prefs.plant) >= 0) next.plant = prefs.plant;
      if (LOC_SORT_MODES.indexOf(prefs.location) >= 0) next.location = prefs.location;
    }
    sortPrefs.plant = next.plant;
    sortPrefs.location = next.location;
    state.filters.plantSort = sortPrefs.plant;
    state.filters.locSort = sortPrefs.location;
    markSortDefaults();
  }

  // 在下拉里给「当前默认排序」补上（默认）标记
  function markSortDefaults() {
    [['plantSort', 'plant'], ['locationSort', 'location']].forEach(function (pair) {
      var sel = $(pair[0]);
      if (!sel) return;
      Array.prototype.forEach.call(sel.options, function (opt) {
        var base = opt.textContent.replace('（默认）', '');
        opt.textContent = base + (opt.value === sortPrefs[pair[1]] ? '（默认）' : '');
      });
    });
  }

  // 排序枚举值转成界面可读名称（去掉「（默认）」后缀），供导出提示/同步状态使用
  function sortModeText(kind, value) {
    var sel = $(kind === 'plant' ? 'plantSort' : 'locationSort');
    var text = value || '';
    if (sel) {
      Array.prototype.some.call(sel.options, function (opt) {
        if (opt.value === value) {
          text = opt.textContent.replace('（默认）', '');
          return true;
        }
        return false;
      });
    }
    return text;
  }

  function saveSortDefault(kind) {
    var sel = $(kind === 'plant' ? 'plantSort' : 'locationSort');
    if (!sel) return;
    var value = sel.value;
    var modes = kind === 'plant' ? PLANT_SORT_MODES : LOC_SORT_MODES;
    if (modes.indexOf(value) < 0) return;
    var next = {
      plant: kind === 'plant' ? value : sortPrefs.plant,
      location: kind === 'location' ? value : sortPrefs.location
    };
    var stamp = new Date().toISOString();

    // 默认排序属于随数据漫游的设置：记录变更时间并推进 dataUpdatedAt，使「导出数据」恢复可点
    DB.setMeta(SORT_META_KEY, next)
      .then(function () { return DB.setMeta('sortDefaultsUpdatedAt', stamp); })
      .then(function () { return DB.setDataUpdatedAt(stamp); })
      .then(function () {
        applySortPrefs(next);
        toast('已设为默认排序：' + sortModeText(kind, value), 'ok');
        return refresh();
      }).catch(function (err) {
        console.error('[PJ] 保存默认排序失败', err);
        toast('保存默认排序失败', 'error');
      });
  }

  function nameCompare(a, b) {
    return String(a || '').localeCompare(String(b || ''), 'zh');
  }

  function sortTime(v) {
    if (!v) return 0;
    var t = Date.parse(v);
    return isNaN(t) ? 0 : t;
  }

  function waterRank(status) {
    if (status === 'overdue') return 0;
    if (status === 'due') return 1;
    if (status === 'ok') return 2;
    return 3;
  }

  function sortPlantList(list, mode) {
    var arr = list.slice();
    var statMap = null;
    if (mode === 'water-due' || mode === 'water-gap' || mode === 'logs-desc') {
      statMap = {};
      arr.forEach(function (p) { statMap[p.id] = statsOf(p); });
    }

    arr.sort(function (a, b) {
      var d;
      if (mode === 'created-desc' || mode === 'created-asc') {
        d = sortTime(a.createdAt) - sortTime(b.createdAt);
        if (d) return mode === 'created-desc' ? -d : d;
      } else if (mode === 'updated-desc') {
        d = sortTime(b.updatedAt || b.createdAt) - sortTime(a.updatedAt || a.createdAt);
        if (d) return d;
      } else if (mode === 'potted-desc' || mode === 'potted-asc') {
        var pa = sortTime(a.pottedAt);
        var pb = sortTime(b.pottedAt);
        if (!pa && !pb) {
          // 都未填写，落到名称比较
        } else if (!pa) {
          return 1;
        } else if (!pb) {
          return -1;
        } else if (pa !== pb) {
          return mode === 'potted-desc' ? pb - pa : pa - pb;
        }
      } else if (mode === 'water-due') {
        var ra = waterRank(statMap[a.id].waterStatus);
        var rb = waterRank(statMap[b.id].waterStatus);
        if (ra !== rb) return ra - rb;
        var da = statMap[a.id].daysSinceWater;
        var db = statMap[b.id].daysSinceWater;
        if (da !== db) return (db === null ? -1 : db) - (da === null ? -1 : da);
      } else if (mode === 'water-gap') {
        var ga = statMap[a.id].daysSinceWater;
        var gb = statMap[b.id].daysSinceWater;
        if (ga === null && gb !== null) return 1;
        if (gb === null && ga !== null) return -1;
        if (ga !== null && gb !== null && ga !== gb) return gb - ga;
      } else if (mode === 'location') {
        var la = locationLabel(a);
        var lb = locationLabel(b);
        if (!la && lb) return 1;
        if (!lb && la) return -1;
        if (la && lb) {
          d = nameCompare(la, lb);
          if (d) return d;
        }
      } else if (mode === 'logs-desc') {
        d = statMap[b.id].logCount - statMap[a.id].logCount;
        if (d) return d;
      }
      return nameCompare(a.name, b.name);
    });
    return arr;
  }

  // 默认地点固定置顶，其余保持当前排序结果
  function pinDefaultLocationFirst(list) {
    for (var i = 0; i < list.length; i += 1) {
      if (list[i] && list[i].isDefault) {
        if (i > 0) list.unshift(list.splice(i, 1)[0]);
        break;
      }
    }
    return list;
  }

  function sortLocationList(list, mode) {
    var arr = list.slice();
    var statMap = null;
    var envCount = null;
    if (mode === 'due' || mode === 'plants-desc') {
      statMap = {};
      arr.forEach(function (l) { statMap[l.id] = locStats(l); });
    }
    if (mode === 'env-desc') {
      envCount = {};
      state.dailyEnv.forEach(function (e) {
        if (e && e.locationId) envCount[e.locationId] = (envCount[e.locationId] || 0) + 1;
      });
    }

    arr.sort(function (a, b) {
      var d;
      if (mode === 'created-desc' || mode === 'created-asc') {
        d = sortTime(a.createdAt) - sortTime(b.createdAt);
        if (d) return mode === 'created-desc' ? -d : d;
      } else if (mode === 'updated-desc') {
        d = sortTime(b.updatedAt || b.createdAt) - sortTime(a.updatedAt || a.createdAt);
        if (d) return d;
      } else if (mode === 'due') {
        d = statMap[b.id].dueWaterCount - statMap[a.id].dueWaterCount;
        if (d) return d;
      } else if (mode === 'plants-desc') {
        d = statMap[b.id].plantCount - statMap[a.id].plantCount;
        if (d) return d;
      } else if (mode === 'env-desc') {
        d = (envCount[b.id] || 0) - (envCount[a.id] || 0);
        if (d) return d;
      }
      return nameCompare(a.name, b.name);
    });
    return pinDefaultLocationFirst(arr);
  }

  /* ================= 地点视图 ================= */

  function renderLocationFilterOptions() {
    // 地点筛选统一按「我的地点」的默认排序；这里不跟随地点页当前临时选的排序
    var ordered = sortLocationList(state.locations, sortPrefs.location || 'name');
    var plantSel = $('plantLocationFilter');
    if (plantSel) {
      var cur = state.filters.location;
      clear(plantSel);
      var oAll = mk('option', null, '全部地点');
      oAll.value = 'all';
      plantSel.appendChild(oAll);
      ordered.forEach(function (l) {
        var o = mk('option', null, l.name);
        o.value = l.id;
        plantSel.appendChild(o);
      });
      var oNone = mk('option', null, '未分配地点');
      oNone.value = 'none';
      plantSel.appendChild(oNone);
      plantSel.value = cur;
      if (!plantSel.value) { plantSel.value = 'all'; state.filters.location = 'all'; }
    }

    var logSel = $('logLocationFilter');
    if (logSel) {
      var curLog = state.filters.logLocation;
      clear(logSel);
      var lAll = mk('option', null, '全部地点');
      lAll.value = 'all';
      logSel.appendChild(lAll);
      ordered.forEach(function (l) {
        var o = mk('option', null, l.name);
        o.value = l.id;
        logSel.appendChild(o);
      });
      var lNone = mk('option', null, '未分配地点');
      lNone.value = 'none';
      logSel.appendChild(lNone);
      logSel.value = curLog;
      if (!logSel.value) { logSel.value = 'all'; state.filters.logLocation = 'all'; }
    }
  }

  function renderLocations() {
    renderLocationFilterOptions();
    var statsHost = $('locationStats');
    clear(statsHost);

    var inCare = activePlants();
    var assigned = inCare.filter(function (p) { return !!p.locationId; }).length;
    var locDue = ST.locationDueList(state.locations, state.plants, state.logs, null, state.envLatestByLoc);

    [
      { k: '地点', v: state.locations.length, u: '个', cls: 'accent' },
      { k: '已归位植物', v: assigned, u: '株' },
      { k: '待浇水地点', v: locDue.length, u: '个', cls: locDue.length ? 'warn' : '' },
      { k: '环境记录', v: state.dailyEnv.length, u: '天' }
    ].forEach(function (s) { statsHost.appendChild(statCard(s)); });

    var grid = $('locationGrid');
    clear(grid);
    var empty = $('locationsEmpty');
    var locSortSel = $('locationSort');
    if (locSortSel) locSortSel.value = state.filters.locSort || 'name';

    if (!state.locations.length) {
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    var search = state.filters.locSearch.trim().toLowerCase();
    var list = state.locations.filter(function (l) {
      if (!search) return true;
      var hay = [l.name, l.orientation, l.ventilation, l.note].join(' ').toLowerCase();
      return hay.indexOf(search) >= 0;
    });
    list = sortLocationList(list, state.filters.locSort || 'name');

    if (!list.length) {
      grid.appendChild(mk('p', 'hint', '没有符合条件的地点，换个关键词试试。'));
      return;
    }

    list.forEach(function (loc) { grid.appendChild(locationCard(loc)); });
  }

  function locationCard(loc) {
    var s = locStats(loc);
    var card = mk('div', 'location-card');

    var head = mk('div', 'loc-head');
    var title = mk('div', 'loc-title');
    title.appendChild(mk('strong', null, loc.name));
    var city = loc.cityId ? state.cityById[loc.cityId] : null;
    var subParts = [city ? city.name : '', loc.orientation, loc.ventilation].filter(Boolean);
    title.appendChild(mk('span', null, subParts.length ? subParts.join(' · ') : (loc.note ? loc.note : '未填写朝向与通风')));
    head.appendChild(title);

    var badgeText;
    var badgeCls;
    if (s.dueWaterCount) { badgeText = s.dueWaterCount + ' 株该浇水'; badgeCls = 'warn'; }
    else if (s.plantCount) { badgeText = '节奏正常'; badgeCls = 'ok'; }
    else { badgeText = '暂无植物'; badgeCls = 'muted'; }
    head.appendChild(mk('span', 'loc-badge ' + badgeCls, badgeText));
    card.appendChild(head);

    // 今日环境（温度块与环境摘要共用；没有今日记录就不拿旧数据顶替）
    var env = todayEnvOf(loc.id);
    var envHigh = env && typeof env.tempHigh === 'number' && !isNaN(env.tempHigh) ? env.tempHigh : null;
    var envLow = env && typeof env.tempLow === 'number' && !isNaN(env.tempLow) ? env.tempLow : null;
    var envTemp = null;
    if (envHigh !== null && envLow !== null) envTemp = Math.round(((envHigh + envLow) / 2) * 10) / 10;
    else if (envHigh !== null) envTemp = envHigh;
    else if (envLow !== null) envTemp = envLow;

    var hasTempLog = s.lastTempValue !== null && s.lastTempValue !== undefined;
    var hasTemp = hasTempLog || envTemp !== null;
    var tempBox = mk('div', 'loc-temp' + (hasTemp ? '' : ' is-empty'));
    if (hasTempLog) {
      var b = mk('b', null, String(s.lastTempValue));
      b.appendChild(mk('small', null, '°C'));
      tempBox.appendChild(b);
      tempBox.appendChild(mk('span', null, ST.relativeDay(s.lastTempAt) + ' · 共 ' + s.tempCount + ' 次记录'));
    } else if (envTemp !== null) {
      // 没有测温记录时回退到今日环境高低温均值
      var envB = mk('b', null, fmtTemp(envTemp));
      envB.appendChild(mk('small', null, '°C'));
      tempBox.appendChild(envB);
      tempBox.appendChild(mk('span', null, '今日环境均温'));
      var envRange = envRangeText(env);
      tempBox.title = '今日环境' + (envRange ? ' ' + envRange : '') + '，均温 ' + fmtTemp(envTemp) + '℃';
    } else {
      tempBox.appendChild(mk('b', null, '暂无温度'));
      tempBox.appendChild(mk('span', null, '记一次温度，或记环境填当天高低温'));
    }
    card.appendChild(tempBox);

    /* 每日环境摘要：只看今天，没有就留空白，不显示旧数据 */
    var envBox = mk('div', 'loc-env' + (env ? '' : ' is-empty'));
    if (env) {
      var rangeText = envRangeText(env);
      if (rangeText) envBox.appendChild(mk('span', 'range', rangeText));
      var sunH = ST.sunHours(env);
      if (sunH) envBox.appendChild(mk('span', 'mini-tag', '☀ ' + sunH + 'h'));
      var lm = levelMeta(env.sunLevel);
      if (lm) {
        var tag = mk('span', 'mini-tag');
        var sw = mk('i', 'sw');
        sw.style.background = lm.color;
        tag.appendChild(sw);
        tag.appendChild(document.createTextNode(lm.label));
        envBox.appendChild(tag);
      }
      var growH = ST.growHours(env);
      if (growH) envBox.appendChild(mk('span', 'mini-tag', '💡 ' + growH + 'h'));
      if (!rangeText && !sunH && !lm && !growH) envBox.appendChild(mk('span', null, '环境记录已填'));
      envBox.appendChild(mk('span', 'mini-tag', ST.relativeDay(env.day + 'T12:00:00')));
      envBox.title = '点击查看/编辑 ' + env.day + ' 的环境';
    } else {
      envBox.textContent = '今日环境未记录，点「记环境」补一条';
    }
    envBox.addEventListener('click', function (e) {
      e.stopPropagation();
      openEnvModal(loc.id);
    });
    card.appendChild(envBox);

    // 关联城市今日天气（当天已有天气记录时展示，方便记环境时参考）
    if (city) {
      var cityToday = cityWeatherOn(loc.id, ST.dayKey(new Date()));
      var citySum = cityWeatherSummary(cityToday);
      if (citySum) {
        var cityBox = mk('div', 'loc-city-weather');
        cityBox.appendChild(mk('span', 'city-name', '🏙️ ' + city.name));
        cityBox.appendChild(mk('span', 'city-sum', citySum));
        cityBox.title = city.name + ' 今日天气：' + citySum;
        card.appendChild(cityBox);
      }
    }

    var people = mk('div', 'loc-people');
    s.plants.slice(0, 6).forEach(function (item) {
      var photo = state.photoById[item.plant.coverPhotoId];
      var dot = mk('span', 'loc-person');
      dot.title = item.plant.name + ' · ' +
        (item.stats.daysSinceWater === null ? '还没有浇水记录' : item.stats.daysSinceWater + ' 天前浇水');
      if (photo) {
        var img = mk('img');
        img.src = PH.urlOfPhoto(photo);
        img.alt = item.plant.name;
        img.loading = 'lazy';
        dot.appendChild(img);
      } else {
        dot.textContent = '🪴';
      }
      dot.addEventListener('click', function (e) {
        e.stopPropagation();
        openPlant(item.plant.id);
      });
      people.appendChild(dot);
    });
    if (s.plantCount > 6) people.appendChild(mk('span', 'loc-more', '+' + (s.plantCount - 6)));
    if (!s.plantCount) people.appendChild(mk('span', 'loc-more', '还没有植物归到这个地点'));
    card.appendChild(people);

    var actions = mk('div', 'loc-actions');
    actions.appendChild(btn('☀️ 记环境', 'btn btn-ghost btn-mini', function (e) {
      e.stopPropagation();
      openEnvModal(loc.id);
    }));
    actions.appendChild(btn('📊 看环境', 'btn btn-ghost btn-mini', function (e) {
      e.stopPropagation();
      openLocationEnvModal(loc.id);
    }));
    actions.appendChild(btn('查看植物', 'btn btn-ghost btn-mini', function (e) {
      e.stopPropagation();
      state.filters.location = loc.id;
      setView('plants');
    }));
    actions.appendChild(btn('编辑', 'btn btn-ghost btn-mini', function (e) {
      e.stopPropagation();
      openLocationModal(loc);
    }));
    var delBtn = btn('🗑', 'btn btn-danger btn-mini', function (e) {
      e.stopPropagation();
      deleteLocationFlow(loc);
    });
    delBtn.title = '删除地点';
    actions.appendChild(delBtn);
    var defaultBtn = btn(loc.isDefault ? '✓ 默认' : '☆ 默认',
      'btn btn-mini ' + (loc.isDefault ? 'btn-primary' : 'btn-ghost'), function (e) {
        e.stopPropagation();
        setDefaultLocation(loc.id);
      });
    defaultBtn.title = loc.isDefault ? '取消默认地点' : '设为默认地点（分析页默认展示）';
    actions.appendChild(defaultBtn);
    card.appendChild(actions);

    card.addEventListener('click', function () {
      state.filters.location = loc.id;
      setView('plants');
    });

    return card;
  }

  /* ---- 地点 CRUD ---- */

  var editingLocationId = null;

  function openLocationModal(loc) {
    editingLocationId = loc ? loc.id : null;
    $('locationModalTitle').textContent = loc ? '编辑地点' : '添加地点';
    $('locationName').value = loc ? loc.name : '';
    fillCitySelects();
    $('locationCity').value = loc && loc.cityId ? loc.cityId : '';
    $('locationOrientation').value = loc ? (loc.orientation || '') : '';
    $('locationVentilation').value = loc ? (loc.ventilation || '') : '';
    $('locationNote').value = loc ? (loc.note || '') : '';
    openModal('modalLocation');
    setTimeout(function () { $('locationName').focus(); }, 40);
  }

  function saveLocationForm(e) {
    e.preventDefault();
    var name = $('locationName').value.trim();
    if (!name) { toast('请填写地点名称', 'warn'); return; }

    var dup = state.locations.filter(function (l) {
      return l.name === name && l.id !== editingLocationId;
    })[0];
    if (dup) { toast('已经有同名地点了', 'warn'); return; }

    var base = editingLocationId ? state.locationById[editingLocationId] : null;
    var stamp = localIso(new Date());
    var loc = {
      id: editingLocationId || DB.uid('loc'),
      name: name.slice(0, 30),
      cityId: $('locationCity').value,
      orientation: $('locationOrientation').value,
      ventilation: $('locationVentilation').value,
      note: $('locationNote').value.trim().slice(0, 200),
      isDefault: base ? !!base.isDefault : false,
      createdAt: base ? base.createdAt : stamp,
      updatedAt: stamp
    };

    DB.saveLocation(loc).then(function () {
      // 地点改名时同步植物的位置镜像文字
      if (base && base.name !== loc.name) {
        var affected = state.plants.filter(function (p) { return p.locationId === loc.id; });
        affected.forEach(function (p) {
          p.location = loc.name;
          p.updatedAt = stamp;
        });
        if (affected.length) return DB.savePlants(affected);
      }
      return null;
    }).then(function () {
      closeModal('modalLocation');
      toast(editingLocationId ? '地点已更新' : '已添加地点「' + loc.name + '」', 'ok');
      refresh();
    }).catch(function (err) {
      console.error('[PJ] 保存地点失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  function setDefaultLocation(locId) {
    var target = state.locationById[locId];
    if (!target) return;
    var next = !target.isDefault;
    var stamp = localIso(new Date());
    var changed = [];
    state.locations.forEach(function (l) {
      var flag = (l.id === locId && next);
      if (!!l.isDefault !== flag) {
        l.isDefault = flag;
        l.updatedAt = stamp;
        changed.push(l);
      }
    });
    if (!changed.length) return;

    DB.saveLocations(changed).then(function () {
      if (next) {
        state.envLocation = locId;
      }
      toast(next ? '已设「' + target.name + '」为默认地点' : '已取消默认地点', 'ok');
      refresh();
    }).catch(function (err) {
      console.error('[PJ] 设置默认地点失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  function deleteLocationFlow(loc) {
    var count = plantsInLocation(loc.id).length;
    confirmDialog(
      '删除地点「' + loc.name + '」',
      count
        ? '该地点下的 ' + count + ' 株植物会变为「未分配地点」（位置文字保留），该地点的温度记录会一并删除且无法恢复。'
        : '该地点没有植物，其温度记录会被一并删除且无法恢复。',
      function () {
        DB.deleteLocation(loc.id).then(function () {
          toast('已删除地点「' + loc.name + '」', 'ok');
          if (state.filters.location === loc.id) state.filters.location = 'all';
          if (state.filters.logLocation === loc.id) state.filters.logLocation = 'all';
          return refresh();
        }).catch(function (err) {
          console.error('[PJ] 删除地点失败', err);
          toast('删除失败：' + (err && err.message ? err.message : err), 'error');
        });
      },
      '删除'
    );
  }

  /* ---- 地点温度扇出 ---- */

  function openLocTempModal(locationId) {
    var loc = state.locationById[locationId];
    if (!loc) return;
    var plants = plantsInLocation(locationId).filter(function (p) { return !p.archived; });
    $('locTempTitle').textContent = '记录「' + loc.name + '」的温度';
    $('locTempLocationId').value = locationId;
    $('locTempAt').value = toLocalInput(new Date());
    $('locTempValue').value = '';
    $('locTempNote').value = '';
    $('locTempHint').textContent = plants.length
      ? '保存后会为这个地点的 ' + plants.length + ' 株植物各记一条温度：' + plants.map(function (p) { return p.name; }).join('、')
      : '这个地点还没有在养植物，先给植物选好地点再来记温度。';
    $('btnSaveLocTemp').disabled = !plants.length;
    openModal('modalLocTemp');
    if (plants.length) setTimeout(function () { $('locTempValue').focus(); }, 40);
  }

  function saveLocTempForm(e) {
    e.preventDefault();
    var locationId = $('locTempLocationId').value;
    var loc = state.locationById[locationId];
    if (!loc) return;
    var value = parseFloat($('locTempValue').value);
    if (isNaN(value)) { toast('请填写温度数值', 'warn'); return; }
    var at = $('locTempAt').value;
    if (!at) { toast('请选择时间', 'warn'); return; }

    var targets = plantsInLocation(locationId).filter(function (p) { return !p.archived; });
    if (!targets.length) { toast('该地点还没有在养植物', 'warn'); return; }

    var stamp = localIso(new Date());
    var sourceId = DB.uid('loctemp');
    var note = $('locTempNote').value.trim().slice(0, 200);
    var atFull = at.length === 16 ? at + ':00' : at;

    var logs = targets.map(function (p) {
      return {
        id: DB.uid('log'),
        plantId: p.id,
        locationId: locationId,
        sourceId: sourceId,
        type: 'temp',
        at: atFull,
        value: value,
        note: note,
        photoId: '',
        createdAt: stamp
      };
    });

    $('btnSaveLocTemp').disabled = true;
    DB.saveLogs(logs).then(function () {
      closeModal('modalLocTemp');
      toast('已为 ' + targets.length + ' 株植物记录 ' + value + ' °C', 'ok');
      refresh();
    }).catch(function (err) {
      console.error('[PJ] 地点温度保存失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
    }).then(function () {
      $('btnSaveLocTemp').disabled = false;
    });
  }

  /* ================= 每日环境：录入 ================= */

  var envModalState = {
    locationId: '', mode: 'single', tab: 'temp', targetDay: '',
    dirty: { temp: false, sun: false, grow: false }
  };

  function resetEnvDirty() {
    envModalState.dirty = { temp: false, sun: false, grow: false };
  }

  function markEnvDirty(key) {
    if (envModalState.dirty && envModalState.dirty[key] !== undefined) {
      envModalState.dirty[key] = true;
    }
  }

  function envDefaultSegments() {
    return [{ start: '09:00', end: '15:00', level: '' }];
  }

  function makeSegmentLevelSelect(value) {
    var sel = mk('select', 'seg-level select');
    sel.setAttribute('aria-label', '光照类型');
    var none = mk('option', null, '未指定');
    none.value = '';
    sel.appendChild(none);
    ST.SUN_LEVEL_ORDER.forEach(function (key) {
      var meta = ST.SUN_LEVELS[key];
      var o = mk('option', null, meta.label);
      o.value = key;
      sel.appendChild(o);
    });
    sel.value = value || '';
    return sel;
  }

  function addSegmentRow(containerId, start, end, keepOne, level) {
    var host = $(containerId);
    if (!host) return null;
    var withLevel = containerId === 'envSunRows';
    var row = mk('div', 'seg-row' + (withLevel ? ' with-level' : ''));

    var s = mk('input');
    s.type = 'time';
    s.value = start || '';
    s.setAttribute('aria-label', '开始时间');

    var e = mk('input');
    e.type = 'time';
    e.value = end || '';
    e.setAttribute('aria-label', '结束时间');

    var levelSel = withLevel ? makeSegmentLevelSelect(level) : null;

    var del = mk('button', 'icon-btn seg-del', '✕');
    del.type = 'button';
    del.title = '删除该时段';
    del.addEventListener('click', function () {
      var count = host.querySelectorAll('.seg-row').length;
      if (keepOne && count <= 1) {
        s.value = '';
        e.value = '';
        if (levelSel) levelSel.value = '';
        return;
      }
      host.removeChild(row);
    });

    row.appendChild(s);
    row.appendChild(e);
    if (levelSel) row.appendChild(levelSel);
    row.appendChild(del);
    host.appendChild(row);
    return row;
  }

  // 光照 / 补光时段按开始时间从早到晚排序（没填开始时间的排在最后，保持原有相对顺序）
  // 只在保存时调用，输入过程中不重排，避免列表跳动
  function sortSegmentRows(containerId) {
    var host = $(containerId);
    if (!host) return;
    var rows = Array.prototype.slice.call(host.querySelectorAll('.seg-row'));
    if (rows.length < 2) return;
    var keyed = rows.map(function (row, idx) {
      var inputs = row.querySelectorAll('input[type="time"]');
      var start = inputs[0] ? inputs[0].value : '';
      return { row: row, start: start || '99:99', idx: idx };
    });
    keyed.sort(function (a, b) {
      if (a.start !== b.start) return a.start < b.start ? -1 : 1;
      return a.idx - b.idx;
    });
    // 顺序没变就不动 DOM，避免输入时间时失焦
    var same = keyed.every(function (k, i) { return k.row === rows[i]; });
    if (same) return;
    var frag = document.createDocumentFragment();
    keyed.forEach(function (k) { frag.appendChild(k.row); });
    host.appendChild(frag);
  }

  function collectSegments(containerId) {
    var out = [];
    var host = $(containerId);
    if (!host) return out;
    var withLevel = containerId === 'envSunRows';
    Array.prototype.forEach.call(host.querySelectorAll('.seg-row'), function (row) {
      var inputs = row.querySelectorAll('input[type="time"]');
      var start = inputs[0] ? inputs[0].value : '';
      var end = inputs[1] ? inputs[1].value : '';
      if (!start || !end || start === end) return;
      var item = { start: start, end: end };
      if (withLevel) {
        var sel = row.querySelector('.seg-level');
        item.level = sel ? sel.value : '';
      }
      out.push(item);
    });
    out.sort(function (a, b) {
      if (a.start !== b.start) return a.start < b.start ? -1 : 1;
      if (a.end !== b.end) return a.end < b.end ? -1 : 1;
      return 0;
    });
    return out;
  }

  function ensureLevelPicker() {
    var host = $('envLevelPicker');
    if (!host || host.childNodes.length) return;
    ST.SUN_LEVEL_ORDER.forEach(function (key) {
      var meta = ST.SUN_LEVELS[key];
      var b = mk('button', 'level-pill');
      b.type = 'button';
      b.setAttribute('data-level', key);
      var sw = mk('i', 'sw');
      sw.style.background = meta.color;
      b.appendChild(sw);
      b.appendChild(document.createTextNode(meta.label));
      b.addEventListener('click', function () {
        setLevelActive(getActiveLevel() === key ? '' : key);
      });
      host.appendChild(b);
    });
  }

  function setLevelActive(key) {
    var host = $('envLevelPicker');
    if (!host) return;
    Array.prototype.forEach.call(host.querySelectorAll('.level-pill'), function (b) {
      var k = b.getAttribute('data-level');
      var on = !!key && k === key;
      b.classList.toggle('is-active', on);
      b.style.background = on ? ST.SUN_LEVELS[k].color : '';
    });
  }

  function getActiveLevel() {
    var host = $('envLevelPicker');
    if (!host) return '';
    var on = host.querySelector('.level-pill.is-active');
    return on ? on.getAttribute('data-level') : '';
  }

  function envExistingDay(locId, day) {
    for (var i = 0; i < state.dailyEnv.length; i += 1) {
      if (state.dailyEnv[i].locationId === locId && state.dailyEnv[i].day === day) return state.dailyEnv[i];
    }
    return null;
  }

  function envFallbackOf(locId, day) {
    return envExistingDay(locId, day) || latestEnvOf(locId);
  }

  function recentTempOf(locId) {
    var list = visibleDailyEnv().filter(function (e) {
      return e.locationId === locId &&
        (typeof e.tempHigh === 'number' || typeof e.tempLow === 'number');
    });
    if (!list.length) return null;
    list.sort(function (a, b) { return String(a.day).localeCompare(String(b.day)); });
    return list[list.length - 1];
  }

  function escapeSvgText(text) {
    return String(text)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function setTempWatermark(el, value) {
    if (!el) return;
    var text = (typeof value === 'number' || typeof value === 'string') ? String(value) : '';
    el.dataset.watermark = text;
    syncTempWatermark(el);
  }

  function syncTempWatermark(el) {
    if (!el) return;
    el.dataset.prevValue = el.value;
    if (el.dataset.placeholderHint === undefined && el.placeholder) {
      el.dataset.placeholderHint = el.placeholder;
    }
    var text = el.dataset.watermark || '';
    var hasValue = el.value !== '' && el.value !== null && el.value !== undefined;
    if (text && !hasValue) {
      // 水印与 placeholder 互斥，避免空值时两层文字重影
      el.placeholder = '';
      var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%">' +
        '<text x="12" y="50%" dominant-baseline="middle" font-family="Poppins, Noto Sans SC, sans-serif" ' +
        'font-size="14" fill="#B8C5C1">' + escapeSvgText(text) + '</text></svg>';
      el.style.backgroundImage = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
      el.style.backgroundRepeat = 'no-repeat';
      el.style.backgroundPosition = 'left center';
    } else {
      if (el.dataset.placeholderHint) el.placeholder = el.dataset.placeholderHint;
      el.style.backgroundImage = '';
    }
  }

  // 空值且显示历史温度水印时，按水印值做一步加减；否则交给原生 number 控件
  function stepWatermarkTemp(el, dir) {
    var base = parseFloat(el.dataset.watermark);
    if (isNaN(base)) return false;
    var step = parseFloat(el.step) || 1;
    var text = String(step);
    var dot = text.indexOf('.');
    var decimals = dot >= 0 ? text.length - dot - 1 : 0;
    var factor = Math.pow(10, decimals);
    var next = Math.round((base + dir * step) * factor) / factor;
    var min = parseFloat(el.min);
    var max = parseFloat(el.max);
    if (!isNaN(min) && next < min) return false;
    if (!isNaN(max) && next > max) return false;
    el.value = String(next);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }

  function bindTempStepWatermark(el) {
    if (!el) return;
    el.dataset.prevValue = el.value;
    el.addEventListener('focus', function () { el.dataset.prevValue = el.value; });
    // 原生上下按钮 / 方向键 / 滚轮在空值时会先按 0 起跳；拦截后改用水印值做基准
    el.addEventListener('beforeinput', function (e) {
      if (e.inputType !== 'insertText') return;
      if ((el.dataset.prevValue || '') !== '') return;
      var step = parseFloat(el.step) || 1;
      var data = parseFloat(e.data);
      if (isNaN(data) || Math.abs(data) !== step) return;
      if (isNaN(parseFloat(el.dataset.watermark))) return;
      e.preventDefault();
      stepWatermarkTemp(el, data > 0 ? 1 : -1);
    });
  }

  function updateEnvRangeHint() {
    var tab = envModalState.tab;
    var text = tab === 'temp'
      ? '高低温逐天填写（单次最多 60 天）。'
      : (tab === 'sun'
        ? '区间内每天写入相同的日晒时段与日晒程度，无需逐天填写（单次最长 365 天）。'
        : '区间内每天写入相同的补光灯时段，无需逐天填写（单次最长 365 天）。');
    $('envRangeHint').textContent = text;
  }

  function fillEnvFields(day, includeNote) {
    var locId = envModalState.locationId;
    if (!locId || !day) return;
    resetEnvDirty();
    var existing = envFallbackOf(locId, day);

    var exact = envExistingDay(locId, day);
    var recent = recentTempOf(locId);
    var hiEl = $('envTempHigh');
    var loEl = $('envTempLow');

    var recentTip = '';
    if (recent) {
      var parts = ['最近记录（' + String(recent.day).slice(5) + '）'];
      if (typeof recent.tempHigh === 'number') parts.push('最高 ' + recent.tempHigh + '°C');
      if (typeof recent.tempLow === 'number') parts.push('最低 ' + recent.tempLow + '°C');
      if (parts.length > 1) recentTip = parts.join(' / ');
    }

    if (hiEl) {
      hiEl.value = exact && typeof exact.tempHigh === 'number' ? exact.tempHigh : '';
      hiEl.title = recentTip;
      setTempWatermark(hiEl, recent && recent.tempHigh);
    }
    if (loEl) {
      loEl.value = exact && typeof exact.tempLow === 'number' ? exact.tempLow : '';
      loEl.title = recentTip;
      setTempWatermark(loEl, recent && recent.tempLow);
    }

    clear($('envSunRows'));
    var segs = (existing && existing.sunSegments && existing.sunSegments.length)
      ? existing.sunSegments : envDefaultSegments();
    segs.forEach(function (seg) {
      addSegmentRow('envSunRows', seg.start, seg.end, true, seg.level || ((existing && existing.sunLevel) || ''));
    });
    ensureLevelPicker();
    setLevelActive((existing && existing.sunLevel) || '');

    clear($('envGrowRows'));
    ((existing && existing.growSegments) || []).forEach(function (seg) {
      addSegmentRow('envGrowRows', seg.start, seg.end, false);
    });

    if (includeNote) $('envNote').value = existing ? (existing.note || '') : '';
    updateEnvCityRef();
  }

  // 记环境弹窗里展示地点所属城市对应日期的天气（单天看所选日期，区间看区间内已有记录）
  function updateEnvCityRef() {
    var el = $('envCityRef');
    if (!el) return;
    var locId = envModalState.locationId;
    var loc = locId ? state.locationById[locId] : null;
    var city = loc && loc.cityId ? state.cityById[loc.cityId] : null;
    if (!city) { el.hidden = true; el.textContent = ''; return; }
    if (envModalState.mode === 'range') {
      var from = $('envDateFrom').value;
      var to = $('envDateTo').value;
      if (!from || !to) { el.hidden = true; el.textContent = ''; return; }
      if (to < from) { var tmp = from; from = to; to = tmp; }
      var list = state.cityWeather.filter(function (w) {
        return w && w.cityId === city.id && w.day && w.day >= from && w.day <= to;
      }).sort(function (a, b) { return String(a.day).localeCompare(String(b.day)); });
      if (!list.length) { el.hidden = true; el.textContent = ''; return; }
      el.hidden = false;
      el.textContent = '关联城市天气（' + city.name + '）：所选区间内已有 ' + list.length + ' 天记录，如 ' +
        String(list[0].day).slice(5) + '：' + cityWeatherSummary(list[0]);
      return;
    }
    var day = $('envDate').value;
    var w = cityWeatherOn(locId, day);
    var sum = cityWeatherSummary(w);
    if (!sum) { el.hidden = true; el.textContent = ''; return; }
    el.hidden = false;
    el.textContent = '关联城市天气（' + city.name + ' ' + String(day).slice(5) + '）：' + sum;
  }

  function setEnvTab(tab) {
    envModalState.tab = tab;
    Array.prototype.forEach.call($('envTabSwitch').querySelectorAll('.seg-btn'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-tab') === tab);
    });
    $('envTempRow').hidden = tab !== 'temp';
    $('envSunPane').hidden = tab !== 'sun';
    $('envGrowPane').hidden = tab !== 'grow';
    $('btnEnvReuseLast').hidden = tab === 'temp';
    $('btnSaveEnv').textContent = tab === 'temp' ? '记录温度' : (tab === 'sun' ? '记录光照' : '记录补光');
    updateEnvRangeHint();
    if (tab === 'temp' && envModalState.mode === 'range') buildEnvDayRows();
  }

  function envRangeDays(maxDays) {
    var from = $('envDateFrom').value;
    var to = $('envDateTo').value;
    if (!from || !to) { toast('请选择开始和结束日期', 'warn'); return null; }
    if (to < from) { to = from; $('envDateTo').value = from; }

    var start = new Date(from + 'T12:00:00');
    var end = new Date(to + 'T12:00:00');
    if (isNaN(start.getTime()) || isNaN(end.getTime())) { toast('日期无效', 'warn'); return null; }

    var days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    if (days > maxDays) {
      toast('一次最多设置 ' + maxDays + ' 天，已截断', 'warn');
      end = new Date(start.getTime() + (maxDays - 1) * 86400000);
      $('envDateTo').value = ST.dayKey(end);
      days = maxDays;
    }

    var out = [];
    var cursor = new Date(start.getTime());
    for (var i = 0; i < days; i += 1) {
      out.push(ST.dayKey(cursor));
      cursor.setDate(cursor.getDate() + 1);
    }
    return out;
  }

  function setEnvMode(mode) {
    envModalState.mode = mode;
    // 单天依赖跨标签脏标记合并保存，批量只写当前标签；切换模式时清空，避免互相误带
    resetEnvDirty();
    Array.prototype.forEach.call($('envModeSwitch').querySelectorAll('.seg-btn'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-mode') === mode);
    });
    $('envSingleBox').hidden = mode !== 'single';
    $('envRangeBox').hidden = mode !== 'range';
    updateEnvRangeHint();
    if (mode === 'range' && envModalState.tab === 'temp') buildEnvDayRows();
    if (typeof updateEnvCityRef === 'function') updateEnvCityRef();
  }

  function buildEnvDayRows() {
    var host = $('envDayRows');
    var locId = envModalState.locationId;

    var prev = {};
    Array.prototype.forEach.call(host.querySelectorAll('.env-day-row'), function (r) {
      prev[r.getAttribute('data-day')] = {
        high: r.querySelector('.h').value,
        low: r.querySelector('.l').value
      };
    });
    clear(host);

    var from = $('envDateFrom').value;
    var to = $('envDateTo').value;
    if (!from || !to) return;
    if (to < from) { to = from; $('envDateTo').value = from; }

    var start = new Date(from + 'T12:00:00');
    var end = new Date(to + 'T12:00:00');
    if (isNaN(start.getTime()) || isNaN(end.getTime())) return;

    var days = Math.round((end.getTime() - start.getTime()) / 86400000) + 1;
    if (days > 60) {
      toast('一次最多补录 60 天，已截断', 'warn');
      end = new Date(start.getTime() + 59 * 86400000);
      $('envDateTo').value = ST.dayKey(end);
      days = 60;
    }

    var cursor = new Date(start.getTime());
    var frag = document.createDocumentFragment();

    for (var i = 0; i < days; i += 1) {
      var key = ST.dayKey(cursor);
      var exist = null;
      for (var j = 0; j < state.dailyEnv.length; j += 1) {
        var item = state.dailyEnv[j];
        if (item.locationId === locId && item.day === key) { exist = item; break; }
      }

      var row = mk('div', 'env-day-row');
      row.setAttribute('data-day', key);
      row.appendChild(mk('span', 'd', key.slice(5) + ' ' + weekdayName(key)));

      var hi = mk('input', 'h');
      hi.type = 'number';
      hi.step = '0.1';
      hi.placeholder = '最高';
      hi.value = prev[key] ? prev[key].high
        : (exist && typeof exist.tempHigh === 'number' ? exist.tempHigh : '');

      var lo = mk('input', 'l');
      lo.type = 'number';
      lo.step = '0.1';
      lo.placeholder = '最低';
      lo.value = prev[key] ? prev[key].low
        : (exist && typeof exist.tempLow === 'number' ? exist.tempLow : '');

      row.appendChild(lo);
      row.appendChild(hi);
      frag.appendChild(row);
      cursor.setDate(cursor.getDate() + 1);
    }

    host.appendChild(frag);
  }

  function openEnvModal(locationId, day) {
    if (!state.locations.length) {
      toast('请先添加地点', 'warn');
      openLocationModal(null);
      return;
    }
    var loc = state.locationById[locationId] || state.locations[0];
    envModalState.locationId = loc.id;
    envModalState.targetDay = day || '';

    $('envLocationId').value = loc.id;
    $('envModalTitle').textContent = '记录「' + loc.name + '」的环境';

    var plants = plantsInLocation(loc.id).filter(function (p) { return !p.archived; });
    $('envModalHint').textContent = plants.length
      ? '这份环境会被该地点的 ' + plants.length + ' 株植物（' + plants.map(function (p) { return p.name; }).join('、') + '）引用，不额外写入养护记录。'
      : '这个地点还没有在养植物，环境会先存下来，之后归到该地点的植物会自动引用。';

    var today = todayInput();
    $('envDate').value = day || today;
    $('envDateFrom').value = day || today;
    $('envDateTo').value = day || today;
    clear($('envDayRows'));

    envModalState.tab = 'temp';
    setEnvMode('single');
    setEnvTab('temp');
    fillEnvFields(day || today, true);
    openModal('modalEnv');
  }

  function reuseLastEnv() {
    var tab = envModalState.tab;
    if (tab === 'temp') return;

    var locId = envModalState.locationId;
    var target = envModalState.mode === 'range' ? $('envDateFrom').value : $('envDate').value;
    var list = ST.envSeries(state.dailyEnv, locId);
    if (!list.length) {
      toast('这个地点还没有可沿用的环境记录', 'warn');
      return;
    }
    var before = list.filter(function (d) { return !target || d.day < target; });
    var pick = before.length ? before[before.length - 1] : list[list.length - 1];

    if (tab === 'sun') {
      clear($('envSunRows'));
      var segs = pick.segments || [];
      if (segs.length) {
        segs.forEach(function (seg) {
          addSegmentRow('envSunRows', seg.start, seg.end, true, seg.level || (pick.level || ''));
        });
      } else {
        addSegmentRow('envSunRows', '', '', true, pick.level || '');
      }
      setLevelActive(pick.level || '');
      markEnvDirty('sun');
      toast('已沿用 ' + pick.day + ' 的日晒时段与程度', 'ok');
    } else {
      clear($('envGrowRows'));
      (pick.growSegments || []).forEach(function (seg) {
        addSegmentRow('envGrowRows', seg.start, seg.end, false);
      });
      markEnvDirty('grow');
      toast('已沿用 ' + pick.day + ' 的补光时段', 'ok');
    }
  }

  function parseTempInput(value, label) {
    if (value === '' || value === null || value === undefined) return { value: null };
    var n = parseFloat(value);
    if (isNaN(n)) return { error: label + '不是有效数字' };
    if (n < -50 || n > 70) return { error: label + '超出 -50~70 °C 的合理范围' };
    return { value: Math.round(n * 10) / 10 };
  }

  function saveEnvForm(e) {
    e.preventDefault();
    var locId = $('envLocationId').value;
    var loc = state.locationById[locId];
    if (!loc) { toast('地点不存在', 'warn'); return; }

    var tab = envModalState.tab;
    var mode = envModalState.mode;
    var note = $('envNote').value.trim().slice(0, 200);
    var btnSave = $('btnSaveEnv');
    var label = tab === 'temp' ? '温度' : (tab === 'sun' ? '日晒' : '补光');
    var items = [];

    if (mode === 'range') {
      if (tab === 'temp') {
        var rows = Array.prototype.slice.call($('envDayRows').querySelectorAll('.env-day-row'));
        if (!rows.length) { toast('请先选择日期区间', 'warn'); return; }

        var bad = 0;
        rows.forEach(function (row) {
          var day = row.getAttribute('data-day');
          var hi = parseTempInput(row.querySelector('.h').value, '最高温');
          var lo = parseTempInput(row.querySelector('.l').value, '最低温');
          if (hi.error || lo.error) { bad += 1; return; }
          if (hi.value !== null && lo.value !== null && hi.value < lo.value) { bad += 1; return; }
          items.push({ locationId: locId, day: day, tempHigh: hi.value, tempLow: lo.value });
        });

        if (!items.length) { toast('没有可保存的日期，请检查高低温', 'warn'); return; }
        if (bad) toast(bad + ' 天的数据无效，已跳过', 'warn');
      } else {
        var days = envRangeDays(365);
        if (!days) return;
        sortSegmentRows(tab === 'sun' ? 'envSunRows' : 'envGrowRows');
        var fields = tab === 'sun'
          ? { sunSegments: collectSegments('envSunRows'), sunLevel: getActiveLevel() }
          : { growSegments: collectSegments('envGrowRows') };
        days.forEach(function (day) {
          var item = { locationId: locId, day: day };
          Object.keys(fields).forEach(function (k) { item[k] = fields[k]; });
          items.push(item);
        });
      }
    } else {
      var singleDay = $('envDate').value;
      if (!singleDay) { toast('请选择日期', 'warn'); return; }
      var item = { locationId: locId, day: singleDay, note: note };
      var dirty = envModalState.dirty || {};

      // 当前标签始终保存；其它标签只有本次实际编辑过才一起保存，避免误写默认时段
      if (tab === 'temp' || dirty.temp) {
        var high = parseTempInput($('envTempHigh').value, '最高温');
        var low = parseTempInput($('envTempLow').value, '最低温');
        if (high.error || low.error) { toast(high.error || low.error, 'warn'); return; }
        if (high.value !== null && low.value !== null && high.value < low.value) {
          toast('最高温不能低于最低温', 'warn');
          return;
        }
        item.tempHigh = high.value;
        item.tempLow = low.value;
      }
      if (tab === 'sun' || dirty.sun) {
        sortSegmentRows('envSunRows');
        item.sunSegments = collectSegments('envSunRows');
        item.sunLevel = getActiveLevel();
      }
      if (tab === 'grow' || dirty.grow) {
        sortSegmentRows('envGrowRows');
        item.growSegments = collectSegments('envGrowRows');
      }
      items.push(item);
    }

    btnSave.disabled = true;
    DB.upsertDailyEnvs(items).then(function () {
      closeModal('modalEnv');
      toast(mode === 'range'
        ? ('已写入 ' + items.length + ' 天的' + label + ' 设置')
        : ('已保存 ' + items[0].day + ' 的环境'), 'ok');
      refresh().then(function () {
        if (!$('modalLocationEnv').hidden) renderLocationEnvCharts();
      });
    }).catch(function (err) {
      console.error('[PJ] 环境保存失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
    }).then(function () { btnSave.disabled = false; });
  }

  function eraseEnvRecords() {
    var locId = $('envLocationId').value;
    var loc = state.locationById[locId];
    if (!loc) { toast('地点不存在', 'warn'); return; }

    var tab = envModalState.tab;
    var mode = envModalState.mode;
    var label = tab === 'temp' ? '温度' : (tab === 'sun' ? '日晒' : '补光');
    var fieldNames = tab === 'temp' ? '最高温、最低温'
      : (tab === 'sun' ? '日晒时段、日晒程度' : '补光时段');
    var fields = tab === 'temp'
      ? { tempHigh: null, tempLow: null }
      : (tab === 'sun'
        ? { sunSegments: [], sunLevel: '' }
        : { growSegments: [] });
    var items = [];
    var rangeText = '';

    if (mode === 'range') {
      var days = envRangeDays(365);
      if (!days) return;
      var daySet = {};
      days.forEach(function (d) { daySet[d] = true; });
      var seen = {};
      state.dailyEnv.forEach(function (e) {
        if (e.locationId !== locId || !daySet[e.day] || seen[e.day]) return;
        seen[e.day] = true;
        var item = { locationId: locId, day: e.day };
        Object.keys(fields).forEach(function (k) { item[k] = fields[k]; });
        items.push(item);
      });
      rangeText = $('envDateFrom').value + ' 至 ' + $('envDateTo').value;
    } else {
      var singleDay = $('envDate').value;
      if (!singleDay) { toast('请选择日期', 'warn'); return; }
      if (!envExistingDay(locId, singleDay)) { toast('该日期没有可擦除的记录', 'warn'); return; }
      var single = { locationId: locId, day: singleDay };
      Object.keys(fields).forEach(function (k) { single[k] = fields[k]; });
      items.push(single);
      rangeText = singleDay;
    }

    if (!items.length) { toast('所选范围内没有可擦除的记录', 'warn'); return; }

    confirmDialog(
      '擦除' + label + '记录',
      '地点：' + loc.name + '；日期：' + rangeText + '；将清除：' + fieldNames + '。其它标签内容与备注会保留。',
      function () {
        var btn = $('btnEnvErase');
        btn.disabled = true;
        DB.upsertDailyEnvs(items).then(function () {
          closeModal('modalEnv');
          toast('已擦除 ' + items.length + ' 天的' + label + '记录', 'ok');
          refresh().then(function () {
            if (!$('modalLocationEnv').hidden) renderLocationEnvCharts();
          });
        }).catch(function (err) {
          console.error('[PJ] 环境擦除失败', err);
          toast('擦除失败：' + (err && err.message ? err.message : err), 'error');
        }).then(function () { btn.disabled = false; });
      },
      '擦除'
    );
  }

  /* ================= 每日环境：分析面板 ================= */

  /* 时间范围 → { from, to }（环境面板与温度面板共用） */
  function rangeBounds(range) {
    var today = ST.dayKey(new Date());
    if (range === 'all') return { from: null, to: today };
    if (range === 'year') return { from: new Date().getFullYear() + '-01-01', to: today };
    var days = parseInt(range, 10) || 30;
    var n = new Date();
    var start = new Date(n.getFullYear(), n.getMonth(), n.getDate() - (days - 1));
    return { from: ST.dayKey(start), to: today };
  }

  // 环境图表的初始可见天数：all → 0（显示全部，不启用拖动）；year → 今年 1 月 1 日到今天；其它 → 近 N 天
  function envWindowDays(range) {
    if (range === 'all') return 0;
    var today = ST.dayKey(new Date());
    if (range === 'year') {
      var from = new Date().getFullYear() + '-01-01';
      var a = new Date(from + 'T12:00:00');
      var b = new Date(today + 'T12:00:00');
      var span = Math.round((b.getTime() - a.getTime()) / 86400000) + 1;
      return Math.max(1, span);
    }
    var days = parseInt(range, 10) || 30;
    return Math.max(1, days);
  }

  var locEnvModalState = { locationId: '', range: '30' };

  function fillLocationEnvDays(series, bounds) {
    var byDay = {};
    series.forEach(function (d) { byDay[d.day] = d; });

    var first = bounds.from;
    if (!first) {
      first = series.length ? series[0].day : ST.dayKey(new Date());
    }
    var last = bounds.to || ST.dayKey(new Date());
    var start = new Date(first + 'T12:00:00');
    var end = new Date(last + 'T12:00:00');
    if (isNaN(start.getTime()) || isNaN(end.getTime()) || end < start) {
      return series;
    }

    var days = [];
    var cursor = new Date(start.getTime());
    // 按起止日期计算上限：全部范围超过一年也要画到今天，同时防止异常数据死循环
    var spanDays = Math.ceil((end.getTime() - start.getTime()) / 86400000) + 1;
    var maxDays = Math.min(3700, spanDays);
    var guard = 0;
    while (cursor <= end && guard < maxDays) {
      var key = ST.dayKey(cursor);
      var hit = byDay[key];
      days.push({
        day: key,
        high: hit ? hit.high : null,
        low: hit ? hit.low : null,
        diff: hit ? hit.diff : null,
        sunH: hit ? hit.sunH : 0,
        growH: hit ? hit.growH : 0,
        level: hit ? hit.level : '',
        segments: hit ? (hit.segments || []) : [],
        growSegments: hit ? (hit.growSegments || []) : [],
        note: hit ? (hit.note || '') : ''
      });
      cursor.setDate(cursor.getDate() + 1);
      guard += 1;
    }
    return days;
  }

  // 地点环境图表的统一取数：两处入口读同一份 visibleDailyEnv、同一范围与补齐规则
  function envChartData(locationId, range) {
    var bounds = rangeBounds(range || '30');
    var series = ST.envSeries(visibleDailyEnv(), locationId, bounds);
    return { bounds: bounds, series: series, days: fillLocationEnvDays(series, bounds) };
  }

  function cityWeatherForLocation(locationId, bounds) {
    var loc = state.locationById[locationId];
    if (!loc || !loc.cityId || !state.cityById[loc.cityId]) return [];
    var today = ST.dayKey(new Date());
    return state.cityWeather.filter(function (w) {
      if (w.cityId !== loc.cityId || !w.day || w.day > today) return false;
      if (bounds.from && w.day < bounds.from) return false;
      if (bounds.to && w.day > bounds.to) return false;
      return true;
    }).sort(function (a, b) { return String(a.day).localeCompare(String(b.day)); });
  }

  function alignCityDays(days, cityList) {
    var map = {};
    cityList.forEach(function (w) { map[w.day] = w; });
    return days.map(function (d) { return map[d.day] || null; });
  }

  function renderLocationEnvCharts() {
    var locId = locEnvModalState.locationId;
    // 图表按当前范围逐天补齐：所选范围有几个日期就画几个槽位，无记录留空
    var data = envChartData(locId, locEnvModalState.range || '30');
    var days = data.days;
    var cityList = cityWeatherForLocation(locId, data.bounds);
    var cityDays = alignCityDays(days, cityList);
    var hasData = data.series.some(function (d) { return d.high !== null || d.low !== null || d.sunH > 0 || d.growH > 0; });
    var loc = state.locationById[locId];
    var city = loc && loc.cityId ? state.cityById[loc.cityId] : null;
    var overlayCity = !!state.envCityOverlay;
    if ($('locEnvCityOverlay')) $('locEnvCityOverlay').checked = overlayCity;
    $('locEnvHint').textContent = (hasData
      ? '以今天为终点显示最近日期；没有记录的日期留空，未来日期不展示。'
      : '这个地方还没有环境记录，可在「记环境」里补录。') +
      (city ? ' 已关联城市「' + city.name + '」' + (overlayCity
        ? '，温度图叠加城市当天均温 ' + cityList.length + ' 天。'
        : '（城市均温叠加已关闭）。') : '') +
      ' 地点与时间范围、数据与「分析 → 地点环境」共用同一份每日环境记录。';

    CH.renderEnvTemp('chartLocEnvTemp', { days: days, city: overlayCity ? cityDays : null, windowDays: 0, rangeText: envDaysRangeText(days) });
    CH.renderSunTrend('chartLocEnvSun', { days: days, windowDays: 0, rangeText: envDaysRangeText(days) });
    setTimeout(function () { CH.resizeAll(); }, 60);
  }

  function openLocationEnvModal(locationId) {
    var loc = state.locationById[locationId];
    if (!loc) { toast('地点不存在', 'warn'); return; }
    locEnvModalState.locationId = loc.id;
    // 与分析页共用同一地点与范围
    state.envLocation = loc.id;
    locEnvModalState.range = state.envRange || '30';
    $('locEnvTitle').textContent = loc.name + ' · 环境趋势';
    $('locEnvRange').value = state.envRange || '30';
    $('locEnvEditDate').value = todayInput();
    openModal('modalLocationEnv');
    renderLocationEnvCharts();
  }

  function renderEnvPanel() {
    var sel = $('envLocation');
    if (!sel) return;

    if (!state.locations.length) {
      clear($('envStats'));
      $('envMonthLabel').textContent = '—';
      clear($('envCalendar'));
      clear($('envCalLegend'));
      CH.renderEnvTemp('chartEnvTemp', { days: [] });
      CH.renderSunTrend('chartSunTrend', { days: [] });
      CH.renderEnvLevel('chartEnvLevel', { items: [] });
      clear(sel);
      return;
    }

    state.envLocation = fillSelect(sel, sortLocationList(state.locations, sortPrefs.location || 'name').map(function (l) {
      return { value: l.id, label: l.name };
    }), state.envLocation);
    $('envRange').value = state.envRange;

    var visibleEnv = visibleDailyEnv();
    var data = envChartData(state.envLocation, state.envRange);
    var bounds = data.bounds;
    var sum = ST.envSummary(
      visibleEnv,
      state.envLocation,
      (state.envRange === 'year' || state.envRange === 'all') ? null : parseInt(state.envRange, 10)
    );

    var chartDays = data.days;
    var cityList = cityWeatherForLocation(state.envLocation, bounds);
    var cityDays = alignCityDays(chartDays, cityList);
    var overlayCity = !!state.envCityOverlay;
    if ($('envCityOverlay')) $('envCityOverlay').checked = overlayCity;

    var host = $('envStats');
    clear(host);
    var cards = [
      { k: '平均日高', v: sum.avgHigh === null ? '—' : sum.avgHigh, u: '°C', cls: 'accent' },
      { k: '平均日低', v: sum.avgLow === null ? '—' : sum.avgLow, u: '°C' },
      { k: '平均日较差', v: sum.avgDiff === null ? '—' : sum.avgDiff, u: '°C' },
      { k: '平均日晒', v: sum.avgSunH === null ? '—' : sum.avgSunH, u: '小时' },
      { k: '补光天数', v: sum.growDays, u: '天' }
    ];
    var linkedLoc = state.locationById[state.envLocation];
    var linkedCity = linkedLoc && linkedLoc.cityId ? state.cityById[linkedLoc.cityId] : null;
    if (linkedCity) cards.push({ k: linkedCity.name + '天气', v: cityList.length, u: '天', cls: 'accent' });
    cards.forEach(function (s) { host.appendChild(statCard(s)); });

    // 图表按当前所选范围逐天补齐：近 30 天固定 30 个日期槽，无记录的日期留空
    var dayIndex = {};
    chartDays.forEach(function (d, i) { dayIndex[d.day] = i; });

    // 该地点植物的浇水/施肥时点，换算成日轴索引；同一天同类型只保留一个点
    var plantIds = plantsInLocation(state.envLocation).map(function (p) { return p.id; });
    function envEventPoints(type) {
      var seen = {};
      var out = [];
      ST.eventPointsByPlantIds(state.logs, type, plantIds).forEach(function (p) {
        var day = ST.dayKey(p.at);
        var idx = dayIndex[day];
        if (idx === undefined || seen[idx]) return;
        seen[idx] = true;
        out.push({ idx: idx, note: p.note || '' });
      });
      return out;
    }

    var chartRangeText = envDaysRangeText(chartDays);
    CH.renderEnvTemp('chartEnvTemp', {
      days: chartDays,
      city: overlayCity ? cityDays : null,
      water: envEventPoints('water'),
      fert: envEventPoints('fertilize'),
      windowDays: 0,
      rangeText: chartRangeText
    });
    CH.renderSunTrend('chartSunTrend', { days: chartDays, windowDays: 0, rangeText: chartRangeText });
    var levelDist = ST.envLevelDistribution(visibleEnv, state.envLocation, bounds);
    levelDist.rangeText = chartRangeText;
    CH.renderEnvLevel('chartEnvLevel', levelDist);
    renderEnvCalendar();
  }

  function renderEnvCalendar() {
    var host = $('envCalendar');
    var legendHost = $('envCalLegend');
    if (!host) return;
    clear(host);
    if (legendHost) clear(legendHost);

    if (!state.envLocation) {
      $('envMonthLabel').textContent = '—';
      return;
    }

    var m = state.envMonth;
    $('envMonthLabel').textContent = m.year + ' 年 ' + m.month + ' 月';

    var data = ST.envMonthCells(visibleDailyEnv(), state.envLocation, m.year, m.month);
    var todayKey = ST.dayKey(new Date());
    var frag = document.createDocumentFragment();

    data.cells.forEach(function (c) {
      var hasData = c.high !== null || c.low !== null || c.sunH > 0;
      var cell = mk('div', 'env-cell' + (c.inMonth ? '' : ' is-out') + (hasData ? ' has-data' : ''));
      if (c.day === todayKey) cell.classList.add('is-today');
      cell.appendChild(mk('span', 'd', String(c.dayNum)));

      var t = mk('span', 't');
      if (c.high !== null && c.low !== null) {
        t.appendChild(mk('i', 'lo', fmtTemp(c.low) + '°'));
        t.appendChild(mk('b', null, fmtTemp(c.high) + '°'));
      } else if (c.high !== null) {
        t.textContent = fmtTemp(c.high) + '°';
      } else if (c.low !== null) {
        t.textContent = fmtTemp(c.low) + '°';
      } else {
        t.textContent = '—';
      }
      cell.appendChild(t);

      var lm = levelMeta(c.level);
      if (lm) {
        var bar = mk('i', 'bar');
        bar.style.background = lm.color;
        cell.appendChild(bar);
      }

      var tip = c.day;
      if (c.high !== null || c.low !== null) tip += ' · ' + fmtTemp(c.low) + '~' + fmtTemp(c.high) + ' °C';
      if (c.sunH) tip += ' · 日晒 ' + c.sunH + 'h';
      if (lm) tip += ' · ' + lm.label;
      if (c.growH) tip += ' · 补光 ' + c.growH + 'h';
      cell.title = tip;
      cell.addEventListener('click', function () {
        openEnvModal(state.envLocation, c.day);
      });
      frag.appendChild(cell);
    });
    host.appendChild(frag);

    if (legendHost) {
      ST.SUN_LEVEL_ORDER.forEach(function (k) {
        var meta = ST.SUN_LEVELS[k];
        var item = mk('span');
        var sw = mk('i');
        sw.style.background = meta.color;
        item.appendChild(sw);
        item.appendChild(document.createTextNode(meta.label));
        legendHost.appendChild(item);
      });
    }
  }

  function shiftEnvMonth(delta) {
    var m = state.envMonth.month + delta;
    var y = state.envMonth.year;
    if (m < 1) { m = 12; y -= 1; }
    if (m > 12) { m = 1; y += 1; }
    state.envMonth = { year: y, month: m };
    renderEnvCalendar();
  }

  /* ================= 植物详情：地点环境 ================= */

  function renderPlantEnv(plant) {
    var todayHost = $('plantEnvToday');
    var listHost = $('plantEnvList');
    clear(todayHost);
    clear(listHost);

    var info = ST.plantEnv(plant, state.dailyEnv, state.locations);
    if (!info.location) {
      var box = mk('div', 'empty');
      box.appendChild(mk('div', 'empty-art', '📍'));
      box.appendChild(mk('h3', null, '这株植物还没有地点'));
      box.appendChild(mk('p', null, '给植物选一个摆放地点，就能自动引用该地点的每日环境（高低温、日晒、补光）。'));
      var acts = mk('div', 'empty-actions');
      acts.appendChild(btn('去设置地点', 'btn btn-primary', function () { openPlantModal(plant); }));
      box.appendChild(acts);
      todayHost.appendChild(box);
      return;
    }

    var todayKey = ST.dayKey(new Date());
    var todayEnv = null;
    for (var i = 0; i < info.series.length; i += 1) {
      if (info.series[i].day === todayKey) { todayEnv = info.series[i]; break; }
    }
    // 今日环境：只显示今天这一条，没有就留空白（历史记录在下方列表里）
    var show = todayEnv;

    var card = mk('div', 'env-today');
    var left = mk('div');
    left.appendChild(mk('span', 'k', '今天的温度区间'));
    var big = mk('div', 'big');
    big.appendChild(mk('b', null, show && show.low !== null ? fmtTemp(show.low) + '°' : '—'));
    big.appendChild(mk('span', null, '–'));
    big.appendChild(mk('b', null, show && show.high !== null ? fmtTemp(show.high) + '°' : '—'));
    if (show && show.diff !== null) big.appendChild(mk('small', null, '日较差 ' + show.diff + '°'));
    left.appendChild(big);
    left.appendChild(mk('span', 'k', '地点：' + info.location.name));
    card.appendChild(left);

    var side = mk('div', 'side');
    if (show) {
      side.appendChild(mk('span', null, '☀ 日晒 ' + (ST.formatSegments(show.segments) || '未记录') + (show.sunH ? '（' + show.sunH + 'h）' : '')));
      var lm = levelMeta(show.level);
      if (lm) {
        var tag = mk('span', 'mini-tag');
        var sw = mk('i', 'sw');
        sw.style.background = lm.color;
        tag.appendChild(sw);
        tag.appendChild(document.createTextNode(lm.label));
        side.appendChild(tag);
      }
      side.appendChild(mk('span', null, '💡 补光 ' + (ST.formatSegments(show.growSegments) || '未开') + (show.growH ? '（' + show.growH + 'h）' : '')));
      if (show.note) side.appendChild(mk('span', null, '备注：' + show.note));
    } else {
      side.appendChild(mk('span', null, '今天还没有环境记录，温度和日晒留空；可点下方按钮补一条。'));
    }
    var envActions = mk('div', 'panel-actions');
    envActions.appendChild(btn('记这个地点的环境', 'btn btn-primary btn-mini', function () {
      openEnvModal(info.location.id, todayKey);
    }));
    envActions.appendChild(btn('去地点页', 'btn btn-ghost btn-mini', function () { setView('locations'); }));
    side.appendChild(envActions);
    card.appendChild(side);
    todayHost.appendChild(card);

    // 固定最近 14 天（含今天）：缺记录的日期也保留空白行，最新一行永远是今天
    var fromDate = new Date(todayKey + 'T12:00:00');
    fromDate.setDate(fromDate.getDate() - 13);
    var rows = fillLocationEnvDays(info.series, { from: ST.dayKey(fromDate), to: todayKey }).reverse();
    if (!info.series.length) {
      listHost.appendChild(mk('p', 'hint', '「' + info.location.name + '」最近 14 天还没有环境记录，点任意日期可补录。'));
    }

    rows.forEach(function (d) {
      var row = mk('div', 'env-row');
      row.appendChild(mk('span', 'd', d.day.slice(5) + ' ' + weekdayName(d.day)));

      var dot = mk('i', 'dot');
      var lm = levelMeta(d.level);
      dot.style.background = lm ? lm.color : '#CBD5E1';
      row.appendChild(dot);

      var t = mk('span', 't');
      t.appendChild(document.createTextNode(
        (d.low === null && d.high === null) ? '—' : fmtTemp(d.low) + '°–' + fmtTemp(d.high) + '°'
      ));
      if (d.diff !== null) t.appendChild(mk('small', null, 'Δ' + d.diff + '°'));
      row.appendChild(t);

      var detail = '日晒 ' + (ST.formatSegments(d.segments) || '未记录');
      if (d.sunH) detail += ' · ' + d.sunH + 'h';
      if (d.growH) detail += ' · 补光 ' + d.growH + 'h';
      row.appendChild(mk('span', 's', detail));

      row.addEventListener('click', function () {
        openEnvModal(info.location.id, d.day);
      });
      listHost.appendChild(row);
    });
  }

  /* ================= 植物列表 ================= */

  function renderPlants() {
    renderLocationFilterOptions();
    var grid = $('plantGrid');
    clear(grid);
    var plantSortSel = $('plantSort');
    if (plantSortSel) plantSortSel.value = state.filters.plantSort || 'name';
    var search = state.filters.search.trim().toLowerCase();
    var filter = state.filters.plant;

    var list = state.plants.filter(function (p) {
      if (filter === 'archived') { if (!p.archived) return false; }
      else if (p.archived) return false;

      if (search) {
        var hay = [p.name, p.species, locationLabel(p), p.note].join(' ').toLowerCase();
        if (hay.indexOf(search) < 0) return false;
      }

      var locFilter = state.filters.location;
      if (locFilter && locFilter !== 'all') {
        if (locFilter === 'none') { if (p.locationId) return false; }
        else if (p.locationId !== locFilter) return false;
      }
      if (filter === 'due' || filter === 'due-fert') {
        var s = statsOf(p);
        if (filter === 'due' && !(s.waterStatus === 'due' || s.waterStatus === 'overdue')) return false;
        if (filter === 'due-fert' && !(s.fertStatus === 'due' || s.fertStatus === 'overdue')) return false;
      }
      return true;
    });
    list = sortPlantList(list, state.filters.plantSort || 'name');

    var empty = $('plantsEmpty');
    if (!state.plants.length) {
      empty.hidden = false;
      return;
    }
    empty.hidden = true;

    if (!list.length) {
      grid.appendChild(mk('p', 'hint', '没有符合条件的植物，换个筛选条件试试。'));
      return;
    }

    list.forEach(function (p) { grid.appendChild(plantCard(p)); });
  }

  /* ================= 植物详情 ================= */

  function openPlant(id) {
    state.currentPlantId = id;
    state.plantTab = 'timeline';
    setView('plant');
  }

  function renderPlantDetail() {
    var plant = findPlant(state.currentPlantId);
    if (!plant) { setView('plants'); return; }
    var stats = statsOf(plant);
    var meta = VIEW_META.plant;
    $('viewTitle').textContent = plant.name;
    $('viewSub').textContent = [plant.species, locationLabel(plant)].filter(Boolean).join(' · ') || meta.sub;

    var hero = $('plantHero');
    clear(hero);

    var cover = mk('div', 'hero-cover');
    var photo = state.photoById[plant.coverPhotoId];
    if (photo) {
      var img = mk('img');
      img.src = PH.urlOfPhoto(photo);
      img.alt = plant.name;
      cover.appendChild(img);
      cover.addEventListener('click', function () {
        var list = plantPhotos(plant.id);
        var idx = list.findIndex(function (p) { return p.id === photo.id; });
        openLightbox(list, idx < 0 ? 0 : idx, plant.id);
      });
    } else {
      cover.appendChild(mk('div', 'cover-fallback', '🪴'));
    }
    hero.appendChild(cover);

    var info = mk('div');
    info.appendChild(mk('h2', null, plant.name));
    info.appendChild(mk('p', 'species', plant.species || '未填写品种'));

    var chips = mk('div', 'hero-chips');
    var heroLoc = locationLabel(plant);
    if (heroLoc) chips.appendChild(mk('span', 'chip muted', '📍 ' + heroLoc));
    var heroLight = ST.lightDemandText(plant);
    if (heroLight) chips.appendChild(mk('span', 'chip muted', '☀️ ' + heroLight));
    if (plant.pottedAt) chips.appendChild(mk('span', 'chip muted', '🪴 上盆 ' + plant.pottedAt));
    if (stats.tempComfort && stats.tempComfort.level !== 'unknown') {
      chips.appendChild(buildTempChip(stats.tempComfort));
    }
    chips.appendChild(mk('span', 'chip' + (plant.archived ? ' muted' : ''), plant.archived ? '已归档' : '在养'));
    info.appendChild(chips);

    var actions = mk('div', 'hero-actions');
    actions.appendChild(btn('记一笔', 'btn btn-primary btn-mini', function () { openLogModal(plant.id, null); }));
    actions.appendChild(btn('加照片', 'btn btn-ghost btn-mini', function () { openPhotoModal(plant.id); }));
    actions.appendChild(btn('编辑资料', 'btn btn-ghost btn-mini', function () { openPlantModal(plant); }));
    if (!plant.archived) {
      actions.appendChild(btn('拆分', 'btn btn-ghost btn-mini', function () { openSplitModal(plant); }));
    }
    actions.appendChild(btn(plant.archived ? '恢复在养' : '归档', 'btn btn-ghost btn-mini', function () {
      toggleArchive(plant);
    }));
    actions.appendChild(btn('删除', 'btn btn-danger btn-mini', function () {
      confirmDialog('删除植物', '将同时删除「' + plant.name + '」的全部养护记录与照片，且无法恢复。建议先导出备份。', function () {
        PH.revokePrefix('thumb:');
        PH.revokePrefix('full:');
        DB.deletePlant(plant.id).then(function () {
          toast('已删除「' + plant.name + '」', 'ok');
          state.currentPlantId = null;
          return loadData();
        }).then(function () {
          setView('plants');
        });
      }, '删除');
    }));
    info.appendChild(actions);

    var kpis = mk('div', 'hero-kpis');
    [
      { k: '距上次浇水', v: stats.daysSinceWater === null ? '—' : stats.daysSinceWater, u: '天' },
      { k: '浇水阈值', v: stats.waterPlan.scoped === 'avg' && !stats.waterCount ? '—' : stats.waterPlan.trigger, u: '天' },
      { k: '距上次施肥', v: stats.daysSinceFert === null ? '—' : stats.daysSinceFert, u: '天' },
      { k: '施肥阈值', v: stats.fertPlan.scoped === 'avg' && !stats.fertCount ? '—' : stats.fertPlan.trigger, u: '天' },
      { k: '照片', v: plantPhotos(plant.id).length, u: '张' }
    ].forEach(function (k) {
      var box = mk('div', 'kpi');
      box.appendChild(mk('span', 'k', k.k));
      var v = mk('span', 'v', String(k.v));
      if (k.v !== '—') v.appendChild(mk('small', null, k.u));
      box.appendChild(v);
      kpis.appendChild(box);
    });
    info.appendChild(kpis);
    hero.appendChild(info);

    Array.prototype.forEach.call(document.querySelectorAll('#plantTabs .subtab'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-tab') === state.plantTab);
    });
    ['timeline', 'logs', 'analysis', 'env', 'profile'].forEach(function (t) {
      $('plantTab' + t.charAt(0).toUpperCase() + t.slice(1)).classList.toggle('is-active', t === state.plantTab);
    });

    renderPlantTimeline(plant);
    renderPlantLogs(plant);
    renderPlantAnalysis(plant);
    renderPlantEnv(plant);
    renderPlantProfile(plant);
  }

  function btn(text, cls, onClick) {
    var b = mk('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  }

  function toggleArchive(plant) {
    plant.archived = !plant.archived;
    plant.updatedAt = localIso(new Date());
    DB.savePlant(plant).then(function () {
      toast(plant.archived ? '已归档' : '已恢复在养', 'ok');
      refresh();
    });
  }

  function plantPhotos(plantId) {
    return state.photos.filter(function (p) {
      if (p.plantId === plantId) return true;
      return Array.isArray(p.plantIds) && p.plantIds.indexOf(plantId) >= 0;
    }).sort(function (a, b) { return new Date(a.takenAt) - new Date(b.takenAt); });
  }

  /* ---------------- 拆分植物 ---------------- */

  var splitState = { plant: null, logs: [], photos: [] };

  function splitLogMode() {
    var checked = document.querySelector('input[name="splitLogMode"]:checked');
    return checked ? checked.value : 'split';
  }

  function syncSplitForm() {
    var mode = splitLogMode();
    var dayWrap = $('splitDayWrap');
    if (dayWrap) dayWrap.hidden = mode !== 'split';
    var total = splitState.logs.length;
    var day = $('splitDay').value || todayInput();
    var moved = 0;
    if (mode === 'split') {
      moved = splitState.logs.filter(function (l) {
        return String(l.at || '').slice(0, 10) >= day;
      }).length;
    }
    var text;
    if (!total) {
      text = '原株目前没有养护记录，拆分后两株都从零开始记录。';
    } else if (mode === 'copy') {
      text = '将把原株的 ' + total + ' 条养护记录复制一份给新株（原株保留），两株各自独立记录。';
    } else if (mode === 'keep') {
      text = '原株的 ' + total + ' 条养护记录只留在原株，新株从零开始记录。';
    } else {
      text = '共 ' + total + ' 条养护记录：' + moved + ' 条（' + day + ' 及之后）归新株，' +
        (total - moved) + ' 条留在原株。';
    }
    $('splitSummary').textContent = text;
  }

  function openSplitModal(plant) {
    if (!plant) return;
    var logs = state.logs.filter(function (l) { return l.plantId === plant.id; });
    var photos = plantPhotos(plant.id);
    splitState = { plant: plant, logs: logs, photos: photos };

    $('splitIntro').textContent = '把「' + plant.name + '」拆成两株独立档案：原株保留，新株复制原株的全部资料，之后各自独立记录。';
    $('splitName').value = plant.name + ' · 2';
    $('splitDay').value = todayInput();
    Array.prototype.forEach.call(document.querySelectorAll('input[name="splitLogMode"]'), function (r) {
      r.checked = r.value === 'split';
    });

    var shareWrap = $('splitShareWrap');
    var canShare = DB.canPhotos() && photos.length > 0;
    shareWrap.hidden = !canShare;
    $('splitSharePhotos').checked = canShare;
    $('splitShareHint').textContent = canShare
      ? '两株共用原有 ' + photos.length + ' 张照片，文件只存一份'
      : '两株共用同一批照片，文件只存一份';

    $('btnSplitConfirm').disabled = false;
    syncSplitForm();
    openModal('modalSplit');
    setTimeout(function () { $('splitName').focus(); $('splitName').select(); }, 40);
  }

  function splitPlant(plant, opts) {
    var nowIso = localIso(new Date());
    // 深拷贝原株档案（规则里的 bands 等嵌套对象不能和原株共用引用）
    var newPlant = JSON.parse(JSON.stringify(plant));
    newPlant.id = DB.uid('plant');
    newPlant.name = opts.name;
    newPlant.createdAt = nowIso;
    newPlant.updatedAt = nowIso;
    newPlant.archived = false;
    if (!opts.sharePhotos) newPlant.coverPhotoId = '';

    var srcLogs = splitState.logs.slice();
    var writeLogs = [];
    if (opts.logMode === 'copy') {
      srcLogs.forEach(function (l) {
        var copy = JSON.parse(JSON.stringify(l));
        copy.id = DB.uid('log');
        copy.plantId = newPlant.id;
        copy.createdAt = nowIso;
        writeLogs.push(copy);
      });
    } else if (opts.logMode === 'split') {
      srcLogs.forEach(function (l) {
        if (String(l.at || '').slice(0, 10) >= opts.day) {
          var moved = JSON.parse(JSON.stringify(l));
          moved.plantId = newPlant.id;
          writeLogs.push(moved);
        }
      });
    }

    return DB.savePlant(newPlant).then(function () {
      return writeLogs.length ? DB.saveLogs(writeLogs) : null;
    }).then(function () {
      if (!opts.sharePhotos || !DB.canPhotos()) return null;
      var chain = Promise.resolve();
      splitState.photos.forEach(function (ph) {
        chain = chain.then(function () { return DB.linkPhotoToPlants(ph.id, [newPlant.id]); });
      });
      return chain;
    }).then(function () {
      return newPlant;
    });
  }

  function submitSplitForm(e) {
    e.preventDefault();
    var plant = splitState.plant;
    if (!plant) return;
    var name = $('splitName').value.trim();
    if (!name) { toast('请填写新株名字', 'warn'); return; }
    var mode = splitLogMode();
    var day = $('splitDay').value;
    if (mode === 'split' && !day) { toast('请选择分界日期', 'warn'); return; }
    var sharePhotos = !$('splitShareWrap').hidden && $('splitSharePhotos').checked;

    var btn = $('btnSplitConfirm');
    if (btn) btn.disabled = true;
    splitPlant(plant, { name: name, logMode: mode, day: day, sharePhotos: sharePhotos })
      .then(function (newPlant) {
        closeModal('modalSplit');
        var extra = mode === 'copy' ? '，并复制了养护记录'
          : (mode === 'split' ? '，分界日之后的记录已转给新株' : '');
        toast('已拆分为「' + plant.name + '」和「' + newPlant.name + '」' + extra, 'ok');
        state.plantTab = 'timeline';
        state.currentPlantId = newPlant.id;
        return loadData().then(function () { setView('plant'); });
      })
      .catch(function (err) {
        console.error('[PJ] 拆分植物失败', err);
        toast('拆分失败：' + (err && err.message ? err.message : err), 'error');
        if (btn) btn.disabled = false;
      });
  }

  function photoPlantIds(photo) {
    if (!photo) return [];
    if (Array.isArray(photo.plantIds) && photo.plantIds.length) return photo.plantIds.slice();
    return photo.plantId ? [photo.plantId] : [];
  }

  /* 原位补回：选择原图后按现有照片 id 重写 blobHash，保留日期/备注/关联，不新增重复记录 */
  function repairPhotoFile(photo) {
    if (!photo || !DB.canPhotos()) return;
    var input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.addEventListener('change', function () {
      var file = input.files && input.files[0];
      if (!file) return;
      PH.compress(file).then(function (res) {
        return PH.hashKey(res.blob).then(function (hash) {
          if (!hash) throw new Error('无法计算图片哈希');
          return DB.savePhotoBlob({
            hash: hash, mime: res.mime, w: res.w, h: res.h,
            blob: res.blob, thumbBlob: res.thumbBlob,
            createdAt: photo.createdAt || new Date().toISOString()
          }).then(function () {
            var ref = {};
            Object.keys(photo).forEach(function (k) { if (k !== 'blobMissing') ref[k] = photo[k]; });
            ref.blobHash = hash;
            ref.exportedAt = ''; // 补回后需要重新备份
            return DB.savePhotoRef(ref);
          });
        });
      }).then(function () {
        toast('已补回照片文件，日期与备注保持不变，请重新导出备份', 'ok');
        refresh();
      }).catch(function (err) {
        console.error('[PJ] 补回照片文件失败', err);
        toast('补回失败：' + (err && err.message ? err.message : err), 'error');
      });
    });
    input.click();
  }

  function renderPlantTimeline(plant) {
    var host = $('plantTimeline');
    clear(host);
    var photos = plantPhotos(plant.id).slice().reverse();
    var logs = state.logs.filter(function (l) { return l.plantId === plant.id; });

    $('timelineHint').textContent = photos.length
      ? '共 ' + photos.length + ' 张照片，点图片可放大并与首张对比'
      : '还没有照片，添加后就能看到生长变化';

    if (!photos.length) {
      var box = mk('div', 'empty');
      box.appendChild(mk('div', 'empty-art', '📷'));
      box.appendChild(mk('h3', null, '还没有生长照片'));
      box.appendChild(mk('p', null, '每两三周拍一张，时间线会帮你看到变化。'));
      var acts = mk('div', 'empty-actions');
      acts.appendChild(btn('+ 添加照片', 'btn btn-primary', function () { openPhotoModal(plant.id); }));
      box.appendChild(acts);
      host.appendChild(box);
      return;
    }

    photos.forEach(function (photo) {
      var item = mk('div', 'tl-item');
      var dateBox = mk('div', 'tl-date');
      dateBox.appendChild(mk('strong', null, ST.fmtDate(photo.takenAt)));
      dateBox.appendChild(mk('span', null, ST.relativeDay(photo.takenAt)));
      item.appendChild(dateBox);

      var card = mk('div', 'tl-card');
      var thumb = mk('div', 'tl-thumb');
      var photoUrl = PH.urlOfPhoto(photo);
      if (!photoUrl) {
        thumb.classList.add('is-missing');
        thumb.appendChild(mk('div', 'thumb-missing', '⚠ 照片文件缺失 · 点击补回原图'));
        thumb.title = '引用存在但文件本体丢失，点击选择原图原位补回';
      } else {
        var img = mk('img');
        img.src = photoUrl;
        img.alt = photo.note || plant.name;
        img.loading = 'lazy';
        img.addEventListener('error', function () {
          thumb.classList.add('is-missing');
          if (img.parentNode) img.parentNode.removeChild(img);
          thumb.appendChild(mk('div', 'thumb-missing', '⚠ 照片文件缺失 · 点击补回原图'));
        });
        thumb.appendChild(img);
      }
      thumb.addEventListener('click', function () {
        if (photo.blobMissing || !PH.urlOfPhoto(photo)) {
          repairPhotoFile(photo);
          return;
        }
        var asc = plantPhotos(plant.id);
        var idx = asc.findIndex(function (p) { return p.id === photo.id; });
        openLightbox(asc, idx < 0 ? 0 : idx, plant.id);
      });
      card.appendChild(thumb);

      var info = mk('div', 'tl-info');
      info.appendChild(mk('strong', null, photo.note || '生长记录'));
      info.appendChild(mk('span', null, '拍摄于 ' + ST.fmtDateTime(photo.takenAt)));

      var chips = mk('div', 'chips');
      var dayKey = ST.dayKey(photo.takenAt);
      var sameDay = logs.filter(function (l) {
        return ST.dayKey(l.at) === dayKey && l.type !== 'temp';
      });
      sameDay.forEach(function (l) {
        chips.appendChild(mk('span', 'chip muted', typeMeta(l.type).icon + ' ' + typeMeta(l.type).label));
      });
      if (chips.childNodes.length) info.appendChild(chips);
      card.appendChild(info);
      item.appendChild(card);
      host.appendChild(item);
    });
  }

  function renderPlantLogs(plant) {
    var host = $('plantLogList');
    clear(host);
    var logs = state.logs.filter(function (l) { return l.plantId === plant.id; })
      .sort(function (a, b) { return new Date(b.at) - new Date(a.at); });
    if (!logs.length) {
      host.appendChild(mk('p', 'hint', '还没有养护记录。'));
      return;
    }
    renderLogRows(host, logs, false);
  }

  var EFFECTIVE_LIGHT_ORDER = ['direct', 'glass', 'curtain', 'diffuse'];

  function summarizePlantLight(series, rangeDays, plant) {
    var hoursByLevel = {};
    EFFECTIVE_LIGHT_ORDER.forEach(function (k) { hoursByLevel[k] = 0; });

    series.forEach(function (d) {
      if (d.segments && d.segments.length) {
        d.segments.forEach(function (seg) {
          var key = seg.level || d.level || '';
          if (EFFECTIVE_LIGHT_ORDER.indexOf(key) < 0) return;
          hoursByLevel[key] += ST.hoursBetween(seg.start, seg.end);
        });
      } else if (EFFECTIVE_LIGHT_ORDER.indexOf(d.level) >= 0 && d.sunH > 0) {
        hoursByLevel[d.level] += d.sunH;
      }
    });
    Object.keys(hoursByLevel).forEach(function (k) {
      hoursByLevel[k] = Math.round(hoursByLevel[k] * 10) / 10;
    });

    var growHours = 0;
    series.forEach(function (d) { growHours += d.growH || 0; });
    growHours = Math.round(growHours * 10) / 10;

    var dominantLevel = '';
    EFFECTIVE_LIGHT_ORDER.forEach(function (k) {
      if (!dominantLevel || hoursByLevel[k] > hoursByLevel[dominantLevel]) dominantLevel = k;
    });

    var goalLevel = ST.normalizeLight(plant.light || '');
    var goalMin = typeof plant.lightHoursMin === 'number' ? plant.lightHoursMin : 0;
    var goalMax = typeof plant.lightHoursMax === 'number' ? plant.lightHoursMax : 0;
    var matchedHours = 0;
    var strongerHours = 0;
    var issue = null;

    if (goalLevel && EFFECTIVE_LIGHT_ORDER.indexOf(goalLevel) >= 0) {
      matchedHours = Math.round((hoursByLevel[goalLevel] + growHours) * 10) / 10;
      EFFECTIVE_LIGHT_ORDER.forEach(function (k) {
        if (EFFECTIVE_LIGHT_ORDER.indexOf(k) < EFFECTIVE_LIGHT_ORDER.indexOf(goalLevel)) {
          strongerHours += hoursByLevel[k];
        }
      });
      strongerHours = Math.round(strongerHours * 10) / 10;

      var strongerOver = strongerHours > matchedHours &&
        (goalMin ? strongerHours >= goalMin * rangeDays : strongerHours > 0);
      var goalIdx = EFFECTIVE_LIGHT_ORDER.indexOf(goalLevel);
      var domIdx = EFFECTIVE_LIGHT_ORDER.indexOf(dominantLevel);

      if (strongerOver) {
        issue = {
          title: '光照档位可能过强',
          text: '植物目标为' + ST.SUN_LEVELS[goalLevel].label + '，但近 ' + rangeDays + ' 天更强档位累计 ' + strongerHours + ' 小时。'
        };
      } else if (goalMin && matchedHours < goalMin * rangeDays) {
        issue = {
          title: '光照时长不足',
          text: '近 ' + rangeDays + ' 天符合目标档位的光照约 ' + matchedHours + ' 小时，低于目标 ' + Math.round(goalMin * rangeDays) + ' 小时。'
        };
      } else if (goalMax && matchedHours > goalMax * rangeDays) {
        issue = {
          title: '光照时长偏多',
          text: '近 ' + rangeDays + ' 天符合目标档位的光照约 ' + matchedHours + ' 小时，高于目标 ' + Math.round(goalMax * rangeDays) + ' 小时。'
        };
      } else if (!goalMin && !goalMax && dominantLevel && dominantLevel !== goalLevel) {
        issue = domIdx < goalIdx
          ? { title: '光照档位可能过强', text: '主要光照档位为' + ST.SUN_LEVELS[dominantLevel].label + '，强于植物目标' + ST.SUN_LEVELS[goalLevel].label + '。' }
          : { title: '光照档位可能偏弱', text: '主要光照档位为' + ST.SUN_LEVELS[dominantLevel].label + '，弱于植物目标' + ST.SUN_LEVELS[goalLevel].label + '。' };
      }
    }

    return {
      rangeDays: rangeDays,
      hoursByLevel: hoursByLevel,
      growHours: growHours,
      dominantLevel: dominantLevel,
      goalLevel: goalLevel,
      goalMin: goalMin,
      goalMax: goalMax,
      matchedHours: matchedHours,
      issue: issue
    };
  }

  function renderPlantAnalysis(plant) {
    var rhythmHost = $('plantCareRhythm');
    var envHost = $('plantCareEnv');
    var issuesHost = $('plantCareIssues');
    if (!rhythmHost || !envHost || !issuesHost) return;
    clear(rhythmHost);
    clear(envHost);
    clear(issuesHost);

    var stats = statsOf(plant);

    function statusText(status) {
      return status === 'overdue' ? '已逾期'
        : status === 'due' ? '待处理'
          : status === 'none' ? '无记录' : '正常';
    }

    [
      { k: '浇水', v: stats.daysSinceWater === null ? '—' : stats.daysSinceWater + ' 天', u: '距上次', cls: stats.waterStatus === 'overdue' ? 'danger' : '' },
      { k: '浇水间隔', v: stats.avgWater + ' 天', u: stats.nextWaterIn === null ? '预计下次 —' : ('预计下次 ' + stats.nextWaterIn + ' 天'), cls: '' },
      { k: '施肥', v: stats.daysSinceFert === null ? '—' : stats.daysSinceFert + ' 天', u: '距上次', cls: stats.fertStatus === 'overdue' ? 'danger' : '' },
      { k: '施肥间隔', v: stats.avgFert + ' 天', u: stats.nextFertIn === null ? '预计下次 —' : ('预计下次 ' + stats.nextFertIn + ' 天'), cls: '' }
    ].forEach(function (s) {
      var card = mk('div', 'care-stat');
      card.appendChild(mk('span', 'k', s.k));
      var v = mk('strong', 'v' + (s.cls ? ' ' + s.cls : ''), s.v);
      card.appendChild(v);
      card.appendChild(mk('span', 'u', s.u));
      rhythmHost.appendChild(card);
    });

    var lightRange = state.plantAnalysis.lightRange || '30';
    var rangeDays = parseInt(lightRange, 10) || 30;
    var envData = null;
    var latestTemp = null;
    var latestLight = null;
    var growDays = 0;
    var light = null;
    if (plant.locationId) {
      envData = envChartData(plant.locationId, lightRange);
      envData.series.forEach(function (d) {
        if ((d.high !== null || d.low !== null) && (!latestTemp || d.day > latestTemp.day)) latestTemp = d;
        if (EFFECTIVE_LIGHT_ORDER.indexOf(d.level) >= 0 && (!latestLight || d.day > latestLight.day)) latestLight = d;
        if (d.growH > 0) growDays += 1;
      });
      light = summarizePlantLight(envData.series, rangeDays, plant);
    }

    function envTag(label, value, color) {
      var tag = mk('span', 'mini-tag care-env-tag');
      if (color) {
        var sw = mk('i', 'sw');
        sw.style.background = color;
        tag.appendChild(sw);
      }
      tag.appendChild(document.createTextNode(label + '：' + value));
      envHost.appendChild(tag);
    }

    if (!plant.locationId) {
      envHost.appendChild(mk('p', 'hint', '这株植物还没有地点，无法引用温度与光照。'));
    } else if (!envData || !envData.series.length) {
      envHost.appendChild(mk('p', 'hint', '所在地点近 ' + rangeDays + ' 天没有环境记录。'));
    } else {
      if (latestTemp) {
        var tempText = latestTemp.high !== null && latestTemp.low !== null
          ? fmtTemp(latestTemp.low) + '°–' + fmtTemp(latestTemp.high) + '°'
          : (latestTemp.high !== null ? '高 ' + fmtTemp(latestTemp.high) + '°' : '低 ' + fmtTemp(latestTemp.low) + '°');
        envTag('温度', tempText + '（' + latestTemp.day.slice(5) + '）', '');
      } else {
        envTag('温度', '近 ' + rangeDays + ' 天无记录', '');
      }
      if (latestLight) {
        var lm = levelMeta(latestLight.level);
        envTag('光照', (lm ? lm.label : latestLight.level) + '（' + latestLight.day.slice(5) + '）', lm ? lm.color : '');
      } else {
        envTag('光照', '近 ' + rangeDays + ' 天无记录', '');
      }
      envTag('补光', growDays + ' 天', growDays ? '#806CA8' : '');
    }

    // 光照充足度：7/14/30 天切换 + 按档位累计小时数
    var lightBox = mk('div', 'care-light');
    var lightHead = mk('div', 'care-light-head');
    lightHead.appendChild(mk('strong', null, '光照充足度'));
    if (plant.light) {
      lightHead.appendChild(mk('span', 'care-light-goal', ST.lightDemandText(plant)));
    } else {
      lightHead.appendChild(mk('span', 'care-light-goal is-empty', '未设置光照需求 · 仅展示分布'));
    }
    lightBox.appendChild(lightHead);

    if (light && light.goalLevel && EFFECTIVE_LIGHT_ORDER.indexOf(light.goalLevel) < 0) {
      lightBox.appendChild(mk('p', 'hint', '当前目标不做充足度判断，只展示有效光照分布。'));
    }

    var rangeRow = mk('div', 'care-light-range');
    ['7', '14', '30'].forEach(function (r) {
      var b = btn('近 ' + r + ' 天', 'btn btn-ghost btn-mini' + (r === lightRange ? ' is-active' : ''), function () {
        state.plantAnalysis.lightRange = r;
        renderPlantAnalysis(plant);
      });
      rangeRow.appendChild(b);
    });
    lightBox.appendChild(rangeRow);

    if (!plant.locationId) {
      lightBox.appendChild(mk('p', 'hint', '设置地点后才能分析实际光照。'));
    } else {
      EFFECTIVE_LIGHT_ORDER.forEach(function (k) {
        if (!light || !light.hoursByLevel[k]) return;
        var meta = ST.SUN_LEVELS[k];
        var maxHours = 0;
        if (light) {
          EFFECTIVE_LIGHT_ORDER.forEach(function (x) { maxHours = Math.max(maxHours, light.hoursByLevel[x]); });
          maxHours = Math.max(maxHours, light.growHours, 1);
        }
        var row = mk('div', 'care-light-item');
        var label = mk('span', 'care-light-label');
        var sw = mk('i', 'sw');
        sw.style.background = meta.color;
        label.appendChild(sw);
        label.appendChild(document.createTextNode(meta.label));
        row.appendChild(label);
        var track = mk('div', 'care-light-track');
        var fill = mk('i', 'care-light-fill');
        fill.style.background = meta.color;
        fill.style.width = Math.round((light.hoursByLevel[k] / maxHours) * 100) + '%';
        track.appendChild(fill);
        row.appendChild(track);
        row.appendChild(mk('span', 'care-light-hours', light.hoursByLevel[k] + ' h'));
        lightBox.appendChild(row);
      });

      if (light && light.growHours > 0) {
        var growRow = mk('div', 'care-light-item');
        var growLabel = mk('span', 'care-light-label');
        var growSw = mk('i', 'sw');
        growSw.style.background = '#806CA8';
        growLabel.appendChild(growSw);
        growLabel.appendChild(document.createTextNode('补光灯'));
        growRow.appendChild(growLabel);
        var growTrack = mk('div', 'care-light-track');
        var growFill = mk('i', 'care-light-fill');
        growFill.style.background = '#806CA8';
        var maxGrow = 1;
        EFFECTIVE_LIGHT_ORDER.forEach(function (x) { maxGrow = Math.max(maxGrow, light.hoursByLevel[x]); });
        maxGrow = Math.max(maxGrow, light.growHours);
        growFill.style.width = Math.round((light.growHours / maxGrow) * 100) + '%';
        growTrack.appendChild(growFill);
        growRow.appendChild(growTrack);
        growRow.appendChild(mk('span', 'care-light-hours', light.growHours + ' h'));
        lightBox.appendChild(growRow);
      }
    }
    envHost.appendChild(lightBox);

    var issues = [];
    function addIssue(title, text, actionLabel, action) {
      if (typeof action !== 'function') action = null;
      issues.push({ title: title, text: text, actionLabel: actionLabel, action: action });
    }

    if (!stats.waterCount) {
      addIssue('浇水无记录', '还没有浇水记录，建议补一条作为周期参考。', '去记浇水', function () { goLogView('water', 'all', plant.id); });
    } else if (stats.waterStatus === 'overdue') {
      addIssue('浇水已逾期', '距上次浇水 ' + stats.daysSinceWater + ' 天，已超过计划间隔。', '去记浇水', function () { goLogView('water', 'all', plant.id); });
    } else if (stats.waterStatus === 'due') {
      addIssue('该浇水了', '距上次浇水 ' + stats.daysSinceWater + ' 天，接近计划时间。', '去记浇水', function () { goLogView('water', 'all', plant.id); });
    }

    if (!stats.fertCount) {
      addIssue('施肥无记录', '还没有施肥记录，建议补一条作为周期参考。', '去记施肥', function () { goLogView('fertilize', 'all', plant.id); });
    } else if (stats.fertStatus === 'overdue') {
      addIssue('施肥已逾期', '距上次施肥 ' + stats.daysSinceFert + ' 天，已超过计划间隔。', '去记施肥', function () { goLogView('fertilize', 'all', plant.id); });
    } else     if (stats.fertStatus === 'due') {
      addIssue('该施肥了', '距上次施肥 ' + stats.daysSinceFert + ' 天，接近计划时间。', '去记施肥', function () { goLogView('fertilize', 'all', plant.id); });
    }

    var tcIssue = stats.tempComfort;
    if (tcIssue && (tcIssue.level === 'warn' || tcIssue.level === 'danger')) {
      addIssue(tempIssueTitle(tcIssue),
        tempStatusPhrase(tcIssue) + '；' + tempComfortLimitsText(tcIssue) + '。',
        plant.locationId ? '去记环境' : '去设置地点',
        function () {
          if (plant.locationId) openEnvModal(plant.locationId);
          else openPlantModal(plant);
        });
    }

    if (!plant.locationId) {
      addIssue('未设置地点', '没有地点就无法引用温度与光照记录。', '去设置地点', function () { openPlantModal(plant); });
    } else {
      if (!latestTemp) {
        addIssue('温度记录缺失', '所在地点近 ' + rangeDays + ' 天没有温度记录。', '去记环境', function () { openEnvModal(plant.locationId); });
      } else {
        var tempAge = Math.round((new Date(ST.dayKey(new Date()) + 'T12:00:00') - new Date(latestTemp.day + 'T12:00:00')) / 86400000);
        if (tempAge > 3) {
          addIssue('温度记录偏旧', '最近一次温度记录是 ' + latestTemp.day + '，已过去 ' + tempAge + ' 天。', '去记环境', function () { openEnvModal(plant.locationId); });
        }
      }
      var goalIsSpecial = light && light.goalLevel && EFFECTIVE_LIGHT_ORDER.indexOf(light.goalLevel) < 0;
      if (!goalIsSpecial && !latestLight) {
        addIssue('光照记录缺失', '所在地点近 ' + rangeDays + ' 天没有有效光照记录（全阴 / 无光照不计入）。', '去记环境', function () { openEnvModal(plant.locationId); });
      } else if (!goalIsSpecial && light && light.issue) {
        addIssue(light.issue.title, light.issue.text, '去记环境', function () { openEnvModal(plant.locationId); });
      }
    }

    if (!issues.length) {
      issuesHost.appendChild(mk('p', 'hint', '暂未发现明显不足。'));
      return;
    }

    issues.forEach(function (item) {
      var row = mk('div', 'care-issue');
      var main = mk('div', 'care-issue-main');
      main.appendChild(mk('strong', null, item.title));
      main.appendChild(mk('span', null, item.text));
      row.appendChild(main);
      if (item.action) {
        var btnEl = btn(item.actionLabel, 'btn btn-ghost btn-mini care-issue-action', item.action);
        row.appendChild(btnEl);
      }
      issuesHost.appendChild(row);
    });
  }

  function renderPlantProfile(plant) {
    var host = $('plantProfile');
    clear(host);
    var stats = statsOf(plant);
    var waterRule = plant.waterRule
      ? (daysRangeText(plant.waterRule.minDays, plant.waterRule.maxDays) || '仅按温度分档')
      : '未设置（用历史平均）';
    var fertRule = plant.fertRule
      ? (daysRangeText(plant.fertRule.minDays, plant.fertRule.maxDays) || '仅按温度分档')
      : '未设置（用历史平均）';
    var waterBands = ruleBandText(plant.waterRule);
    var fertBands = ruleBandText(plant.fertRule);
    var tempValue = stats.waterPlan.temp;
    var envInfo = plant.locationId ? state.envLatestByLoc[plant.locationId] : null;
    var tempText = tempValue === null || tempValue === undefined
      ? '未知（无环境与测温数据）'
      : fmtTemp(tempValue) + '℃（' + (stats.waterPlan.tempSource === 'log'
        ? '最近测温'
        : '地点环境' + (envInfo ? ' ' + envInfo.day.slice(5) : '')) + '）';
    [
      ['品种 / 学名', plant.species || '—'],
      ['摆放地点', locationLabel(plant) || '—'],
      ['光照需求', ST.lightDemandText(plant) || '—'],
      ['颗粒土占比', typeof plant.soilGrain === 'number' ? plant.soilGrain + '%' : '—'],
      ['通风需求', ((plant.ventilationNeed || '') +
        (plant.ventilationNote ? ' · ' + plant.ventilationNote : '')) || '—'],
      ['上盆 / 入手', plant.pottedAt || '—'],
      ['浇水周期', waterRule + (waterBands ? '；温度分档：' + waterBands : '')],
      ['施肥周期', fertRule + (fertBands ? '；温度分档：' + fertBands : '')],
      ['当前温度', tempText],
      ['温度舒适区间', (function () {
        var tc = stats.tempComfort ? stats.tempComfort.comfort : ST.tempComfortOf(plant);
        return fmtTemp(tc.min) + '–' + fmtTemp(tc.max) + '℃（绿灯；红灯 <' +
          fmtTemp(tc.alarmLow) + '℃ 或 ≥' + fmtTemp(tc.alarmHigh) + '℃）';
      })()],
      ['温度状态', (function () {
        var tcStat = stats.tempComfort;
        if (!tcStat || tcStat.level === 'unknown') return '暂无近 7 天温度数据';
        return tcStat.label + '（' + tempComfortLimitsText(tcStat) + '）· ' + tempStatusPhrase(tcStat);
      })()],
      ['当前判断', '浇水 ' + statusLabel(stats.waterStatus) + '（阈值 ' + stats.waterPlan.trigger +
        ' 天）· 施肥 ' + statusLabel(stats.fertStatus) + '（阈值 ' + stats.fertPlan.trigger + ' 天）'],
      ['浇水次数', stats.waterCount + ' 次（平均 ' + (stats.waterCount > 1 ? stats.avgWater + ' 天' : '—') + '）'],
      ['施肥次数', stats.fertCount + ' 次（平均 ' + (stats.fertCount > 1 ? stats.avgFert + ' 天' : '—') + '）'],
      ['记录总数', stats.logCount + ' 条'],
      ['照片数量', plantPhotos(plant.id).length + ' 张'],
      ['备注', plant.note || '—']
    ].forEach(function (pair) {
      var box = mk('div', 'profile-item');
      box.appendChild(mk('span', 'k', pair[0]));
      box.appendChild(mk('span', 'v', pair[1]));
      host.appendChild(box);
    });
  }

  /* ================= 记录列表 ================= */

  function renderLogFilterOptions() {
    var sel = $('logPlantFilter');
    var cur = state.filters.logPlant;
    clear(sel);
    var all = mk('option', null, '全部植物');
    all.value = 'all';
    sel.appendChild(all);
    // 与「我的植物」默认排序一致
    sortPlantList(state.plants, sortPrefs.plant || 'name').forEach(function (p) {
      var o = mk('option', null, p.name);
      o.value = p.id;
      sel.appendChild(o);
    });
    sel.value = cur;
    if (!sel.value) { sel.value = 'all'; state.filters.logPlant = 'all'; }
  }

  function filteredLogs() {
    var f = state.filters;
    var now = Date.now();
    return state.logs.filter(function (l) {
      if (f.logPlant !== 'all' && l.plantId !== f.logPlant) return false;
      if (f.logType !== 'all' && l.type !== f.logType) return false;
      if (f.logLocation && f.logLocation !== 'all') {
        var plant = findPlant(l.plantId);
        var pid = plant ? (plant.locationId || '') : '';
        if (f.logLocation === 'none') { if (pid) return false; }
        else if (pid !== f.logLocation) return false;
      }
      if (f.logRange !== 'all') {
        var at = new Date(l.at).getTime();
        if (f.logRange === 'year') {
          if (new Date(l.at).getFullYear() !== new Date().getFullYear()) return false;
        } else {
          var days = parseInt(f.logRange, 10);
          if (now - at > days * 86400000) return false;
        }
      }
      return true;
    }).sort(function (a, b) { return new Date(b.at) - new Date(a.at); });
  }

  function renderRecords() {
    renderLogFilterOptions();
    renderLocationFilterOptions();
    var host = $('logList');
    clear(host);
    var logs = filteredLogs();
    if (!logs.length) {
      var box = mk('div', 'empty');
      box.appendChild(mk('div', 'empty-art', '📝'));
      box.appendChild(mk('h3', null, '没有符合条件的记录'));
      box.appendChild(mk('p', null, state.logs.length ? '换个筛选条件，或者新增一条记录。' : '记录第一次浇水，分析就会开始工作。'));
      var acts = mk('div', 'empty-actions');
      acts.appendChild(btn('+ 新增记录', 'btn btn-primary', function () { openLogModal(null, null); }));
      box.appendChild(acts);
      host.appendChild(box);
      return;
    }
    renderLogRows(host, logs, true);
  }

  /* 同一次提交（同植物 + 同 sourceId）的多条记录折叠成一组 */
  function groupLogs(list) {
    var out = [];
    var index = {};
    list.forEach(function (log) {
      if (!log.sourceId) {
        out.push({ key: log.id + '|' + log.plantId, sourceId: '', logs: [log], isGroup: false });
        return;
      }
      var key = log.plantId + '|' + log.sourceId;
      var hit = index[key];
      if (hit) { hit.logs.push(log); return; }
      hit = { key: key, sourceId: log.sourceId, logs: [log], isGroup: true };
      index[key] = hit;
      out.push(hit);
    });
    return out.map(function (g) {
      if (g.logs.length > 1) {
        // 组内按固定类型顺序展示（浇水 → 施肥 → 换盆 → 修剪 → 温度 → 笔记）
        g.logs.sort(function (a, b) {
          var ia = TYPE_ORDER.indexOf(a.type);
          var ib = TYPE_ORDER.indexOf(b.type);
          return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        });
        return g;
      }
      return { key: g.logs[0].id + '|' + g.logs[0].plantId, sourceId: g.sourceId, logs: [g.logs[0]], isGroup: false };
    });
  }

  function refLabel(log) {
    return log && log.refPlantName ? '🔗 引用自 ' + log.refPlantName : '';
  }

  function renderLogRows(host, logs, showPlant) {
    groupLogs(logs).forEach(function (g) {
      host.appendChild(g.isGroup ? logGroupItem(g, showPlant) : logItem(g.logs[0], showPlant));
    });
  }

  function logGroupItem(group, showPlant) {
    var logs = group.logs;
    var metas = logs.map(function (l) { return typeMeta(l.type); });
    var wrap = mk('div', 'log-group-wrap');

    var row = mk('div', 'log-item log-group');
    var icon = mk('div', 'log-icon ' + logs[0].type, metas[0].icon);
    icon.appendChild(mk('span', 'log-count', String(logs.length)));
    row.appendChild(icon);

    var main = mk('div', 'log-main');
    var title = (showPlant ? plantName(logs[0].plantId) + ' · ' : '') +
      metas.map(function (m) { return m.label; }).join(' + ');
    main.appendChild(mk('strong', null, title));

    var parts = logs.map(function (l) {
      var m = typeMeta(l.type);
      var hasVal = l.value !== null && l.value !== undefined && m.unit;
      return m.label + (hasVal ? ' ' + l.value + m.unit : '');
    });
    var note = logs[0].note || '';
    main.appendChild(mk('span', null, ' ' + parts.join(' / ') + (note ? ' · ' + note : '')));
    var groupRef = refLabel(logs[0]);
    if (groupRef) main.appendChild(mk('span', 'ref-tag', groupRef));
    row.appendChild(main);

    var photoLog = null;
    for (var i = 0; i < logs.length; i += 1) {
      if (logs[i].photoId && state.photoById[logs[i].photoId]) { photoLog = logs[i]; break; }
    }
    if (photoLog) {
      var img = mk('img', 'log-thumb');
      img.src = PH.urlOfPhoto(state.photoById[photoLog.photoId]);
      img.alt = '记录照片';
      img.loading = 'lazy';
      img.addEventListener('click', function () {
        var list = plantPhotos(photoLog.plantId);
        var idx = list.findIndex(function (p) { return p.id === photoLog.photoId; });
        openLightbox(list, idx < 0 ? 0 : idx, photoLog.plantId);
      });
      row.appendChild(img);
    }

    var when = mk('div', 'log-when');
    when.appendChild(mk('strong', null, ST.fmtDate(logs[0].at)));
    when.appendChild(mk('span', null, ST.fmtDateTime(logs[0].at).slice(11) + ' · ' + ST.relativeDay(logs[0].at)));
    row.appendChild(when);

    var tools = mk('div', 'log-tools');
    var toggle = mk('button', 'icon-btn', '▾');
    toggle.type = 'button';
    toggle.title = '展开这一次的全部记录';

    var del = mk('button', 'icon-btn', '🗑');
    del.type = 'button';
    del.title = '删除这一次的全部记录';
    del.addEventListener('click', function (e) {
      e.stopPropagation();
      var batchCount = state.logs.filter(function (l) { return l.sourceId === group.sourceId; }).length;
      confirmDialog(
        '删除整组记录',
        '这一次共 ' + batchCount + ' 条记录（' + metas.map(function (m) { return m.label; }).join(' + ') + '），会一起删除。',
        function () {
          DB.deleteLogsBySource(group.sourceId).then(function () {
            toast('已删除 ' + batchCount + ' 条记录', 'ok');
            refresh();
          }).catch(function (err) {
            console.error('[PJ] 整组删除失败', err);
            toast('删除失败', 'error');
          });
        },
        '全部删除'
      );
    });
    tools.appendChild(toggle);
    tools.appendChild(del);
    row.appendChild(tools);
    wrap.appendChild(row);

    var children = mk('div', 'log-children');
    children.hidden = true;
    logs.forEach(function (l) { children.appendChild(logItem(l, false, true)); });
    wrap.appendChild(children);

    toggle.addEventListener('click', function (e) {
      e.stopPropagation();
      children.hidden = !children.hidden;
      toggle.textContent = children.hidden ? '▾' : '▴';
      wrap.classList.toggle('is-open', !children.hidden);
    });

    return wrap;
  }

  function feedGroupItem(logs) {
    var metas = logs.map(function (l) { return typeMeta(l.type); });
    var row = mk('div', 'feed-item');
    row.appendChild(mk('div', 'feed-icon log-icon ' + logs[0].type, metas[0].icon));
    var main = mk('div', 'feed-main');
    main.appendChild(mk('strong', null, plantName(logs[0].plantId) + ' · ' +
      metas.map(function (m) { return m.label; }).join(' + ')));
    var note = logs[0].note;
    if (note) {
      main.appendChild(mk('span', null, ' ' + note));
    } else {
      var vals = logs.filter(function (l) {
        return l.value !== null && l.value !== undefined && typeMeta(l.type).unit;
      }).map(function (l) { return l.value + ' ' + typeMeta(l.type).unit; });
      if (vals.length) main.appendChild(mk('span', null, ' ' + vals.join(' / ')));
    }
    row.appendChild(main);
    row.appendChild(mk('span', 'feed-time', ST.relativeDay(logs[0].at) + ' ' + ST.fmtDateTime(logs[0].at).slice(11)));
    return row;
  }

  function logItem(log, showPlant, asChild) {
    var meta = typeMeta(log.type);
    var row = mk('div', 'log-item');

    var icon = mk('div', 'log-icon ' + log.type, meta.icon);
    row.appendChild(icon);

    var main = mk('div', 'log-main');
    var strong = mk('strong', null, (showPlant ? plantName(log.plantId) + ' · ' : '') + meta.label);
    main.appendChild(strong);
    var detail = [];
    if (log.value !== null && log.value !== undefined && log.value !== '' && meta.unit) detail.push(log.value + ' ' + meta.unit);
    if (log.locationId && state.locationById[log.locationId]) detail.push('📍 ' + state.locationById[log.locationId].name);
    if (log.note) detail.push(log.note);
    if (detail.length) main.appendChild(mk('span', null, ' ' + detail.join(' · ')));
    var refText = refLabel(log);
    if (refText) main.appendChild(mk('span', 'ref-tag', refText));
    row.appendChild(main);

    if (log.photoId && state.photoById[log.photoId]) {
      var img = mk('img', 'log-thumb');
      img.src = PH.urlOfPhoto(state.photoById[log.photoId]);
      img.alt = '记录照片';
      img.loading = 'lazy';
      img.addEventListener('click', function () {
        var list = plantPhotos(log.plantId);
        var idx = list.findIndex(function (p) { return p.id === log.photoId; });
        openLightbox(list, idx < 0 ? 0 : idx, log.plantId);
      });
      row.appendChild(img);
    }

    var when = mk('div', 'log-when');
    when.appendChild(mk('strong', null, ST.fmtDate(log.at)));
    when.appendChild(mk('span', null, ST.fmtDateTime(log.at).slice(11) + ' · ' + ST.relativeDay(log.at)));
    row.appendChild(when);

    var tools = mk('div', 'log-tools');
    var edit = mk('button', 'icon-btn', '✎');
    edit.type = 'button';
    edit.title = '编辑';
    edit.addEventListener('click', function (e) {
      e.stopPropagation();
      openLogModal(log.plantId, log);
    });
    tools.appendChild(edit);
    var del = mk('button', 'icon-btn', '🗑');
    del.type = 'button';
    del.title = '删除';
    del.addEventListener('click', function (e) {
      e.stopPropagation();
      if (asChild) {
        confirmDialog('删除记录', '只删除这一条「' + meta.label + '」记录，同组的其它记录保留。', function () {
          DB.deleteLog(log.id).then(function () {
            toast('已删除', 'ok');
            refresh();
          });
        }, '删除');
        return;
      }
      var batch = log.sourceId
        ? state.logs.filter(function (l) { return l.sourceId === log.sourceId; }).length
        : 0;
      if (batch > 1) {
        var locName = log.locationId && state.locationById[log.locationId]
          ? state.locationById[log.locationId].name
          : '该地点';
        confirmDialog('删除地点温度', '这次是「' + locName + '」同时记录的 ' + batch + ' 条温度，会一起删除。', function () {
          DB.deleteLogsBySource(log.sourceId).then(function () {
            toast('已删除 ' + batch + ' 条温度记录', 'ok');
            refresh();
          }).catch(function (err) {
            console.error('[PJ] 批量删除失败', err);
            toast('删除失败', 'error');
          });
        }, '全部删除');
        return;
      }
      confirmDialog('删除记录', '确定删除这条「' + meta.label + '」记录吗？', function () {
        DB.deleteLog(log.id).then(function () {
          toast('已删除', 'ok');
          refresh();
        });
      }, '删除');
    });
    tools.appendChild(del);
    row.appendChild(tools);
    return row;
  }

  /* ================= 分析 ================= */

  function fillSelect(sel, items, current) {
    clear(sel);
    items.forEach(function (it) {
      var o = mk('option', null, it.label);
      o.value = it.value;
      sel.appendChild(o);
    });
    var exists = items.some(function (it) { return it.value === current; });
    sel.value = exists ? current : (items[0] ? items[0].value : '');
    return sel.value;
  }

  var PALETTE = ['#0E7C66', '#2563EB', '#F59E0B', '#7C3AED', '#DC2626', '#0891B2'];

  function renderAnalysis() {
    if (!state.plants.length) {
      clear($('analysisSummary'));
      CH.renderInterval('chartInterval', { series: [] });
      clear($('heatmap'));
      var tbodyEmpty = $('analysisTable').querySelector('tbody');
      clear(tbodyEmpty);
      var trEmpty = mk('tr');
      var tdEmpty = mk('td', null, '还没有植物数据，先添加一株植物。');
      tdEmpty.colSpan = 7;
      trEmpty.appendChild(tdEmpty);
      tbodyEmpty.appendChild(trEmpty);
      renderEnvPanel();
      return;
    }

    // 分析页植物筛选也按「我的植物」默认排序
    var plantItems = [{ value: 'all', label: '全部植物' }].concat(
      sortPlantList(state.plants, sortPrefs.plant || 'name').map(function (p) {
        return { value: p.id, label: p.name };
      })
    );

    state.analysisPlant = fillSelect($('analysisPlant'), plantItems, state.analysisPlant);

    var years = ST.availableYears(state.logs).map(function (y) { return { value: String(y), label: y + ' 年' }; });
    var yearVal = fillSelect($('heatYear'), years, String(state.heatYear));
    state.heatYear = parseInt(yearVal, 10) || new Date().getFullYear();

    renderAnalysisSummary();
    renderIntervalChart();
    renderHeatmap();
    renderEnvPanel();
    renderAnalysisTable();
  }

  function renderAnalysisSummary() {
    var host = $('analysisSummary');
    clear(host);
    var cards;

    if (state.analysisPlant === 'all') {
      var waterLogs = state.logs.filter(function (l) { return l.type === 'water'; });
      var fertLogs = state.logs.filter(function (l) { return l.type === 'fertilize'; });
      var ov = ST.overview(state.plants, state.logs, null, state.envLatestByLoc);
      var dueWater = ov.dueList.filter(function (d) { return d.kind === 'water'; }).length;
      // 测温记录 = 有温度的天数（按地点 + 日期去重）：
      // 既算每日环境里填了高/低温的天，也算地点页「记温度」扇出的历史温度日志
      var tempKeys = {};
      var tempCount = 0;
      state.dailyEnv.forEach(function (e) {
        if (!e) return;
        var high = typeof e.tempHigh === 'number' && !isNaN(e.tempHigh);
        var low = typeof e.tempLow === 'number' && !isNaN(e.tempLow);
        if (!high && !low) return;
        var key = (e.locationId || '') + '|' + (e.day || '');
        if (tempKeys[key]) return;
        tempKeys[key] = true;
        tempCount += 1;
      });
      state.logs.forEach(function (l) {
        if (!l || l.type !== 'temp') return;
        var locId = l.locationId || '';
        if (!locId) {
          var owner = findPlant(l.plantId);
          locId = owner && owner.locationId ? owner.locationId : ('plant:' + l.plantId);
        }
        var key = locId + '|' + ST.dayKey(l.at);
        if (tempKeys[key]) return;
        tempKeys[key] = true;
        tempCount += 1;
      });
      cards = [
        {
          k: '浇水记录', v: waterLogs.length, u: '次',
          goTitle: '查看浇水记录',
          go: function () { goLogView('water'); }
        },
        {
          k: '施肥记录', v: fertLogs.length, u: '次',
          goTitle: '查看施肥记录',
          go: function () { goLogView('fertilize'); }
        },
        {
          k: '待浇水', v: dueWater, u: '株', cls: dueWater ? 'warn' : '',
          goTitle: '查看需要浇水的植物',
          go: function () {
            resetPlantFilters();
            state.filters.plant = 'due';
            if ($('plantFilter')) $('plantFilter').value = 'due';
            setView('plants');
          }
        },
        {
          k: '测温记录', v: tempCount, u: '天',
          goTitle: tempCount ? '去我的地点查看环境与测温记录' : '还没有测温记录，去我的地点记温度',
          go: function () { setView('locations'); }
        }
      ];
    } else {
      var plant = findPlant(state.analysisPlant);
      if (!plant) { host.appendChild(mk('p', 'hint', '植物不存在')); return; }
      var s = statsOf(plant);
      var goWater = function () { goLogView('water', 'all', plant.id); };
      var goFert = function () { goLogView('fertilize', 'all', plant.id); };
      cards = [
        { k: '浇水次数', v: s.waterCount, u: '次', goTitle: '查看该株的浇水记录', go: goWater },
        { k: '平均浇水间隔', v: s.waterCount > 1 ? s.avgWater : '—', u: '天', cls: 'accent', goTitle: '查看该株的浇水记录', go: goWater },
        { k: '浇水周期', v: s.waterPlan.scoped === 'avg' ? '—' : daysRangeText(s.waterPlan.minDays, s.waterPlan.maxDays), goTitle: '查看该株的浇水记录', go: goWater },
        { k: '施肥周期', v: s.fertPlan.scoped === 'avg' ? '—' : daysRangeText(s.fertPlan.minDays, s.fertPlan.maxDays), goTitle: '查看该株的施肥记录', go: goFert },
        { k: '距上次浇水', v: s.daysSinceWater === null ? '—' : s.daysSinceWater, u: '天', cls: s.waterStatus === 'overdue' ? 'warn' : '', goTitle: '查看该株的浇水记录', go: goWater },
        { k: '平均施肥间隔', v: s.fertCount > 1 ? s.avgFert : '—', u: '天', goTitle: '查看该株的施肥记录', go: goFert }
      ];
    }
    cards.forEach(function (c) { host.appendChild(statCard(c)); });
  }

  function renderIntervalChart() {
    var rangeSel = $('envRange');
    var rangeText = '近 30 天';
    if (rangeSel) {
      var opt = Array.prototype.find.call(rangeSel.options, function (o) { return o.value === state.envRange; });
      if (opt) rangeText = opt.text;
    }
    var windowDays = envWindowDays(state.envRange);
    var sub = $('analysisIntervalSub');
    if (sub) {
      sub.textContent = windowDays > 0
        ? '平均间隔、最近一次距今多久、下次大概什么时候 · 完整历史已绘制，默认展示' + rangeText + '（与地点环境一致），可拖动滑块或缩放查看其它区间'
        : '平均间隔、最近一次距今多久、下次大概什么时候 · 完整历史已绘制';
    }

    if (state.analysisPlant === 'all') {
      var series = [];
      activePlants().slice(0, 6).forEach(function (p, i) {
        var data = ST.intervalSeries(state.logs, p.id, 'water');
        if (!data.series.length) return;
        series.push({
          name: p.name,
          color: PALETTE[i % PALETTE.length],
          points: data.series.map(function (d) { return { at: d.at, gap: d.gap }; })
        });
      });
      CH.renderInterval('chartInterval', { series: series, avg: null, windowDays: windowDays });
      return;
    }

    var plant = findPlant(state.analysisPlant);
    if (!plant) return;
    var s = statsOf(plant);
    var water = ST.intervalSeries(state.logs, plant.id, 'water');
    var fert = ST.intervalSeries(state.logs, plant.id, 'fertilize');
    CH.renderInterval('chartInterval', {
      series: [
        { name: '浇水间隔', color: '#2563EB', points: water.series },
        { name: '施肥间隔', color: '#F59E0B', points: fert.series }
      ],
      avg: { value: s.waterCount > 1 ? s.avgWater : null, color: '#2563EB', label: '浇水平均 ' + s.avgWater + ' 天' },
      windowDays: windowDays
    });
  }

  function renderHeatmap() {
    var host = $('heatmap');
    clear(host);
    var hm = ST.heatmap(state.logs, state.heatYear);

    var table = mk('table', 'heat-table');
    var thead = mk('thead');
    var headRow = mk('tr');
    var tbody = mk('tbody');

    hm.weeks.forEach(function (week) {
      var monday = week.days[0];
      var th = mk('th', null, monday ? monday.key.slice(5) : '');
      if (monday) th.title = monday.key + '（周一）';
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);

    for (var row = 0; row < 7; row += 1) {
      var tr = mk('tr');
      hm.weeks.forEach(function (week) {
        var d = week.days[row];
        var td = mk('td');
        var level = d && d.inYear ? hm.levelOf(d.count) : 0;
        var cell = mk('div', 'heat-cell lv' + level + (d && d.isToday ? ' is-today' : ''));
        if (d && !d.inYear) cell.style.visibility = 'hidden';
        if (d) {
          var counts = {};
          (d.types || []).forEach(function (t) { counts[t] = (counts[t] || 0) + 1; });
          var parts = TYPE_ORDER.filter(function (t) { return counts[t]; }).map(function (t) {
            return typeMeta(t).label + '×' + counts[t];
          });
          cell.title = d.key + '：' + (parts.length ? parts.join(' / ') : '无记录');
        }
        td.appendChild(cell);
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    host.appendChild(table);
  }

  function renderAnalysisTable() {
    var tbody = $('analysisTable').querySelector('tbody');
    clear(tbody);
    state.plants.forEach(function (p) {
      var s = statsOf(p);
      var tr = mk('tr');
      tr.appendChild(mk('td', null, p.name));
      tr.appendChild(mk('td', null, String(s.waterCount)));
      tr.appendChild(mk('td', null, s.waterCount > 1 ? s.avgWater + ' 天' : '—'));
      tr.appendChild(mk('td', null, s.daysSinceWater === null ? '—' : s.daysSinceWater + ' 天'));
      tr.appendChild(mk('td', null, String(s.fertCount)));
      tr.appendChild(mk('td', null, s.fertCount > 1 ? s.avgFert + ' 天' : '—'));
      tr.appendChild(mk('td', null, s.waterPlan.scoped === 'avg' && !s.waterCount
        ? '—'
        : s.waterPlan.trigger + ' 天'));
      var td = mk('td');
      var badge = badgeFor(s);
      td.appendChild(mk('span', 'chip' + (badge.cls === 'is-overdue' ? ' warn' : badge.cls === 'is-ok' ? '' : ' muted'), badge.text));
      tr.appendChild(td);
      tr.addEventListener('click', function () { openPlant(p.id); });
      tbody.appendChild(tr);
    });
  }

  /* ================= 数据管理 ================= */

  /* 统一的「标签：值」提示片段，数据 / 照片两行共用同一套点号分隔 */
  function appendSyncPart(parts, text, value) {
    if (value === undefined) {
      if (text) parts.push(text);
      return;
    }
    if (value === '' || value === null) return;
    parts.push(text ? (text + '：' + value) : String(value));
  }

  /* 最后一段状态：需要提醒时用 strong.sync-alert 加重，否则普通文字 */
  function appendSyncStatus(node, text, alert) {
    if (alert) {
      var mark = document.createElement('strong');
      mark.className = 'sync-alert';
      mark.textContent = text;
      node.appendChild(mark);
    } else {
      node.appendChild(document.createTextNode(text));
    }
  }

  function renderData() {
    var host = $('dataStats');
    clear(host);
    // 共用同一份文件的照片只算一次体积
    var photoBytes = 0;
    var photoFiles = 0;
    var seenHash = {};
    state.photos.forEach(function (p) {
      var key = p.blobHash || ('id:' + p.id);
      if (seenHash[key]) return;
      seenHash[key] = true;
      photoFiles += 1;
      photoBytes += (p.blob && p.blob.size ? p.blob.size : 0) + (p.thumbBlob && p.thumbBlob.size ? p.thumbBlob.size : 0);
    });

    var stats = [
      {
        k: '植物', v: state.plants.length, u: '株', cls: 'accent',
        go: function () { setView('plants'); }, goTitle: '去我的植物'
      },
      {
        k: '地点', v: state.locations.length, u: '个',
        go: function () { setView('locations'); }, goTitle: '去我的地点'
      },
      {
        k: '环境记录', v: state.dailyEnv.length, u: '天',
        go: function () { setView('analysis'); }, goTitle: '去分析页看地点环境'
      },
      {
        k: '养护记录', v: state.logs.length, u: '条',
        go: function () { setView('records'); }, goTitle: '去养护记录'
      },
      {
        k: '照片', v: state.photos.length, u: '张',
        go: goPhotoLibrary, goTitle: '去照片库'
      },
      {
        k: '照片体积', v: PH.formatBytes(photoBytes), u: '',
        go: goPhotoLibrary, goTitle: '去照片库'
      }
    ];
    if (state.photos.length > photoFiles) {
      stats.push({
        k: '共用文件', v: photoFiles, u: '个（去重后）', cls: 'accent',
        go: goPhotoLibrary, goTitle: '去照片库'
      });
    }
    stats.forEach(function (s) { host.appendChild(statCard(s)); });

    var modeNote = DB.getMode() === 'idb'
      ? '当前使用 IndexedDB，可以保存照片。'
      : '当前浏览器在 file:// 下禁用了 IndexedDB，已降级为 localStorage（不支持照片）。建议用 Chrome / Edge 打开，或用 python -m http.server 起一个本地静态服务。';
    $('storageHint').textContent = modeNote;

    DB.estimate().then(function (e) {
      var fill = $('storageBarFill');
      if (!e || !e.quota) { fill.style.width = '3%'; return; }
      var pct = Math.min(100, Math.max(1.5, (e.usage / e.quota) * 100));
      fill.style.width = pct.toFixed(1) + '%';
      $('storageHint').textContent = modeNote + ' 浏览器配额约 ' + PH.formatBytes(e.quota) + '，已用 ' + PH.formatBytes(e.usage) + '。';
    });

    $('exportHint').textContent = '正在估算体积…';

    // 非照片数据的导出统计：与照片的「上次导出 / 最后变化」对称
    var dataSync = $('dataSyncHint');
    if (dataSync) {
      // 数据已全部导出时按钮置灰，改默认排序后恢复可点
      var exportDataBtn = $('btnExportData');
      var setDataBtn = function (upToDate) {
        if (!exportDataBtn) return;
        exportDataBtn.disabled = !!upToDate;
        exportDataBtn.textContent = upToDate ? '数据已全部导出' : '仅导出数据';
        exportDataBtn.title = upToDate ? '数据已是最新，无需重复导出' : '只含文字数据，不含照片，约几十 KB，适合经常导出';
      };
      Promise.all([DB.getDataUpdatedAt(), DB.getDataExportedAt()]).then(function (res) {
        var updated = res[0] || '';
        var exported = res[1] || '';
        var hasData = state.plants.length || state.locations.length || state.dailyEnv.length || state.logs.length;
        if (!hasData) {
          dataSync.textContent = '暂无文字数据，添加植物或记录后可导出。';
          setDataBtn(false);
          return;
        }
        var updatedText = updated ? ST.fmtDateTime(updated) : '—';
        var parts = [];
        appendSyncPart(parts, '上次导出数据', exported ? ST.fmtDateTime(exported) : '尚未导出');
        appendSyncPart(parts, '数据最后变化', updatedText);
        if (!exported) {
          parts.push('建议先导出一次');
          dataSync.textContent = parts.join(' · ');
          setDataBtn(false);
          return;
        }
        var changed = timeOf(updated) > timeOf(exported);
        dataSync.textContent = parts.join(' · ') + ' · ';
        appendSyncStatus(dataSync, changed
          ? '有新的改动，建议重新导出'
          : '已是最新，无新改动', changed);
        setDataBtn(!changed);
      }).catch(function () {
        dataSync.textContent = '';
        setDataBtn(false);
      });
    }

    BK.estimate().then(function (info) {
      var photoNote = info.photos + ' 张照片' +
        (info.photoFiles && info.photoFiles < info.photos
          ? '（去重后 ' + info.photoFiles + ' 个文件）'
          : '');
      $('exportHint').textContent = '共 ' + info.plants + ' 株植物、' + info.locations + ' 个地点、' +
        (info.dailyEnv || 0) + ' 天环境、' + info.logs + ' 条记录、' + photoNote + '。' +
        '数据包约 ' + PH.formatBytes(info.withoutPhotoBytes) + '，含全部照片约 ' + PH.formatBytes(info.withPhotoBytes) + '。';

      var sync = $('photoSyncHint');
      if (sync) {
        if (!DB.canPhotos()) {
          sync.textContent = '当前存储模式不支持照片，只能导出 / 导入数据包。';
        } else if (!info.photos) {
          sync.textContent = '还没有照片。加了照片之后，「导出新增照片」只会打包没导出过的那几张。';
        } else {
          var last = info.photoExportedAt ? ST.fmtDateTime(info.photoExportedAt) : '尚未导出';
          var changedAt = info.photoUpdatedAt ? ST.fmtDateTime(info.photoUpdatedAt) : '—';
          var parts = [];
          appendSyncPart(parts, '上次导出照片', last);
          appendSyncPart(parts, '照片最后变化', changedAt);
          sync.textContent = parts.join(' · ') + ' · ';

          if (info.pendingPhotos) {
            var status = '待导出 ' + info.pendingPhotos + ' 张 · 约 ' +
              PH.formatBytes(info.pendingPhotoBytes);
            if (!info.photoExportedAt) status += ' · 建议先导出一次';
            appendSyncStatus(sync, status, true);
          } else if (!info.photoExportedAt) {
            appendSyncStatus(sync, '建议先导出一次', true);
          } else {
            appendSyncStatus(sync, '照片已全部导出，无新改动', false);
          }
        }
        sync.hidden = false;
      }

      refreshExportBadge(info.pendingPhotos);
      var photosBtn = $('btnExportPhotos');
      if (photosBtn) {
        photosBtn.disabled = !DB.canPhotos() || !info.pendingPhotos;
        photosBtn.textContent = info.pendingPhotos
          ? ('导出新增照片（' + info.pendingPhotos + ' 张）')
          : '照片已全部导出';
      }
    }).catch(function () {
      $('exportHint').textContent = '估算失败，可直接导出。';
    });

    $('importHint').textContent = '可一次选择数据包与图片包（可多选），导入前会对比文件与本机的时间，' +
      '自动勾选有变化的部分。' + (DB.canPhotos() ? '照片始终只补不删。' : '当前模式不支持照片，导入时会跳过照片数据。');

    // 页内标签：数据与备份 / 照片
    setDataTab(state.dataTab || 'storage');
  }

  /* 顶部导出按钮上的待导张数角标 */
  function refreshExportBadge(pending) {
    var badge = $('exportBadge');
    if (!badge || typeof pending !== 'number') return;
    badge.hidden = pending <= 0;
    badge.textContent = pending > 99 ? '99+' : String(pending);
    badge.title = pending > 0
      ? pending + ' 张照片尚未导出；右上角「完整备份」会包含全部照片'
      : '';
  }

  function syncExportBadge() {
    if (!DB.canPhotos()) { refreshExportBadge(0); return; }
    DB.pendingPhotoStats().then(function (st) {
      refreshExportBadge(st.count);
    }).catch(function () { /* 角标失败不影响使用 */ });
  }

  /* ================= 照片库（数据管理 · 照片标签） ================= */

  function setDataTab(tab) {
    // 城市天气已搬到「地点」页：旧值 cityWeather 回退到数据与备份
    state.dataTab = tab === 'photos' ? 'photos' : 'storage';
    var tabs = $('dataTabs');
    if (tabs) {
      Array.prototype.forEach.call(tabs.querySelectorAll('.subtab'), function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-dtab') === state.dataTab);
      });
    }
    ['storage', 'photos'].forEach(function (name) {
      var pane = $('dataPane' + name.charAt(0).toUpperCase() + name.slice(1));
      if (pane) pane.classList.toggle('is-active', name === state.dataTab);
    });
    if (state.dataTab === 'photos') renderPhotoLibrary();
  }

  /* 地点页页内标签：地点 / 城市天气 */
  function setLocationTab(tab) {
    state.locationTab = tab === 'cityWeather' ? 'cityWeather' : 'locations';
    var tabs = $('locationTabs');
    if (tabs) {
      Array.prototype.forEach.call(tabs.querySelectorAll('.subtab'), function (b) {
        b.classList.toggle('is-active', b.getAttribute('data-ltab') === state.locationTab);
      });
    }
    ['locations', 'cityWeather'].forEach(function (name) {
      var pane = $('locationPane' + name.charAt(0).toUpperCase() + name.slice(1));
      if (pane) pane.classList.toggle('is-active', name === state.locationTab);
    });
    if (state.locationTab === 'cityWeather') renderCityWeather();
  }

  var editingCityId = null;
  var pendingCityWeatherImport = null;

  function cityWeatherCount(cityId) {
    return state.cityWeather.filter(function (w) { return w.cityId === cityId; }).length;
  }

  function fillCitySelects() {
    var weatherSel = $('weatherCity');
    var locationSel = $('locationCity');
    var trendSel = $('cityTrendCity');
    var cities = state.cities.slice().sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), 'zh');
    });
    if (weatherSel) {
      var weatherVal = weatherSel.value;
      clear(weatherSel);
      cities.forEach(function (c) {
        var o = mk('option', null, c.name + (c.province ? ' · ' + c.province : ''));
        o.value = c.id;
        weatherSel.appendChild(o);
      });
      if (weatherVal && state.cityById[weatherVal]) weatherSel.value = weatherVal;
    }
    if (trendSel) {
      clear(trendSel);
      if (!cities.length) {
        var emptyOpt = mk('option', null, '未选择城市');
        emptyOpt.value = '';
        trendSel.appendChild(emptyOpt);
        state.cityTrendCity = '';
      } else {
        cities.forEach(function (c) {
          var o = mk('option', null, c.name + (c.province ? ' · ' + c.province : ''));
          o.value = c.id;
          trendSel.appendChild(o);
        });
        if (!state.cityTrendCity || !state.cityById[state.cityTrendCity]) {
          state.cityTrendCity = cities[0].id;
        }
        trendSel.value = state.cityTrendCity;
      }
    }
    if (locationSel) {
      var locVal = locationSel.value;
      clear(locationSel);
      var none = mk('option', null, '未关联');
      none.value = '';
      locationSel.appendChild(none);
      cities.forEach(function (c) {
        var o = mk('option', null, c.name);
        o.value = c.id;
        locationSel.appendChild(o);
      });
      if (locVal) locationSel.value = locVal;
    }
  }

  function renderCityList() {
    var host = $('cityList');
    if (!host) return;
    clear(host);
    if (!state.cities.length) {
      host.appendChild(mk('p', 'hint', '还没有城市。先在下方添加城市，再录入或导入天气。'));
      return;
    }
    state.cities.slice().sort(function (a, b) {
      return String(a.name).localeCompare(String(b.name), 'zh');
    }).forEach(function (c) {
      var row = mk('div', 'city-row');
      var main = mk('div', 'city-row-main');
      main.appendChild(mk('strong', null, c.name));
      main.appendChild(mk('span', null, (c.province ? c.province + ' · ' : '') + cityWeatherCount(c.id) + ' 天天气'));
      row.appendChild(main);
      var actionsEl = mk('div', 'city-row-actions');
      actionsEl.appendChild(btn('编辑', 'btn btn-ghost btn-mini', function () {
        editingCityId = c.id;
        $('cityName').value = c.name || '';
        $('cityProvince').value = c.province || '';
        $('btnSaveCity').textContent = '保存城市';
        $('cityName').focus();
      }));
      actionsEl.appendChild(btn('删除', 'btn btn-danger btn-mini', function () {
        confirmDialog('删除城市', '删除「' + c.name + '」会同时删除该城市的天气记录，并解除已绑定小地点的关联。', function () {
          DB.deleteCity(c.id).then(function () {
            return loadData();
          }).then(function () {
            editingCityId = null;
            $('btnSaveCity').textContent = '添加城市';
            renderCityWeather();
            toast('已删除城市', 'ok');
          }).catch(function (err) {
            console.error('[PJ] 删除城市失败', err);
            toast('删除失败：' + (err && err.message ? err.message : err), 'error');
          });
        }, '删除');
      }));
      row.appendChild(actionsEl);
      host.appendChild(row);
    });
  }

  function recentCityWeatherOf(cityId) {
    if (!cityId) return null;
    var today = ST.dayKey(new Date());
    var list = state.cityWeather.filter(function (w) {
      if (w.cityId !== cityId || !w.day || w.day > today) return false;
      var hasHigh = typeof w.high === 'number';
      var hasLow = typeof w.low === 'number';
      var hasWeather = typeof w.weather === 'string' && w.weather.trim();
      return hasHigh || hasLow || hasWeather;
    });
    if (!list.length) return null;
    list.sort(function (a, b) { return String(a.day).localeCompare(String(b.day)); });
    return list[list.length - 1];
  }

  function fillCityWeatherForm() {
    var cityId = $('weatherCity') ? $('weatherCity').value : '';
    var day = $('weatherDay') ? $('weatherDay').value : '';
    var hiEl = $('weatherHigh');
    var loEl = $('weatherLow');
    var txtEl = $('weatherText');
    if (!hiEl || !loEl || !txtEl) return;

    var exact = cityId && day
      ? state.cityWeather.filter(function (w) { return w.cityId === cityId && w.day === day; })[0]
      : null;
    var recent = exact ? null : recentCityWeatherOf(cityId);

    if (exact) {
      hiEl.value = typeof exact.high === 'number' ? exact.high : '';
      loEl.value = typeof exact.low === 'number' ? exact.low : '';
      txtEl.value = exact.weather || '';
      setTempWatermark(hiEl, '');
      setTempWatermark(loEl, '');
      setTempWatermark(txtEl, '');
      var exactTip = '已录入 ' + exact.day + ' 的天气';
      hiEl.title = exactTip;
      loEl.title = exactTip;
      txtEl.title = exactTip;
      return;
    }

    hiEl.value = '';
    loEl.value = '';
    txtEl.value = '';
    setTempWatermark(hiEl, recent && typeof recent.high === 'number' ? recent.high : '');
    setTempWatermark(loEl, recent && typeof recent.low === 'number' ? recent.low : '');
    setTempWatermark(txtEl, recent && recent.weather ? recent.weather : '');
    var recentTip = recent
      ? '最近记录（' + recent.day + '）'
        + (typeof recent.high === 'number' ? ' 最高 ' + recent.high + '°C' : '')
        + (typeof recent.low === 'number' ? ' 最低 ' + recent.low + '°C' : '')
        + (recent.weather ? ' ' + recent.weather : '')
      : '';
    hiEl.title = recentTip;
    loEl.title = recentTip;
    txtEl.title = recentTip;
  }

  function renderCityWeather() {
    fillCitySelects();
    renderCityList();
    var dayInput = $('weatherDay');
    if (dayInput && !dayInput.value) dayInput.value = todayInput();
    fillCityWeatherForm();
    var hint = $('cityWeatherImportHint');
    if (hint && !pendingCityWeatherImport) {
      hint.textContent = 'CSV 表头可用 city,day,high,low,weather 或 城市,日期,最高温,最低温,天气；city 按「城市名称」匹配。支持 UTF-8 / UTF-16 / GBK(GB18030)，Excel 推荐另存为「CSV UTF-8（逗号分隔）」；也支持分号/制表符分隔。';
    }
    renderCityTrend();
  }

  /* ---- 城市天气趋势：城市高/低温 + 可选叠加绑定地点当天观测均值 ---- */
  function cityTrendData(cityId, range) {
    var city = cityId ? state.cityById[cityId] : null;
    var today = ST.dayKey(new Date());
    var bounds = rangeBounds(range || '30');
    var weather = city ? state.cityWeather.filter(function (w) {
      return w && w.cityId === cityId && w.day && w.day <= today;
    }) : [];
    var wByDay = {};
    weather.forEach(function (w) { wByDay[w.day] = w; });

    var locIds = {};
    state.locations.forEach(function (l) { if (l.cityId === cityId) locIds[l.id] = true; });
    var envObjs = state.dailyEnv.filter(function (e) {
      return e && e.day && e.day <= today && locIds[e.locationId];
    });
    var envByDay = {};
    envObjs.forEach(function (e) {
      if (!envByDay[e.day]) envByDay[e.day] = { highs: [], lows: [] };
      if (typeof e.tempHigh === 'number' && !isNaN(e.tempHigh)) envByDay[e.day].highs.push(e.tempHigh);
      if (typeof e.tempLow === 'number' && !isNaN(e.tempLow)) envByDay[e.day].lows.push(e.tempLow);
    });

    var from = bounds.from;
    if (!from) {
      var earliest = '';
      weather.forEach(function (w) { if (!earliest || w.day < earliest) earliest = w.day; });
      envObjs.forEach(function (e) { if (!earliest || e.day < earliest) earliest = e.day; });
      from = earliest || today;
    }
    var to = bounds.to || today;
    if (from > to) from = to;

    var days = [];
    var cursor = new Date(from + 'T12:00:00');
    var end = new Date(to + 'T12:00:00');
    var guard = 0;
    while (cursor <= end && guard < 3700) {
      var key = ST.dayKey(cursor);
      var w = wByDay[key] || null;
      var agg = envByDay[key] || null;
      days.push({
        day: key,
        high: w && typeof w.high === 'number' && !isNaN(w.high) ? w.high : null,
        low: w && typeof w.low === 'number' && !isNaN(w.low) ? w.low : null,
        weather: w ? (w.weather || '') : '',
        obsHigh: agg && agg.highs.length ? Math.round(ST.mean(agg.highs) * 10) / 10 : null,
        obsLow: agg && agg.lows.length ? Math.round(ST.mean(agg.lows) * 10) / 10 : null
      });
      cursor.setDate(cursor.getDate() + 1);
      guard += 1;
    }
    return {
      cityId: cityId,
      cityName: city ? city.name : '',
      overlay: !!state.cityTrendOverlay,
      days: days
    };
  }

  function renderCityTrend() {
    var citySel = $('cityTrendCity');
    var rangeSel = $('cityTrendRange');
    var ovSel = $('cityTrendOverlay');
    if (citySel) citySel.value = state.cityTrendCity;
    if (rangeSel) rangeSel.value = state.cityTrendRange;
    if (ovSel) ovSel.checked = !!state.cityTrendOverlay;
    var cityId = state.cityTrendCity;
    if (!cityId || !state.cityById[cityId]) {
      CH.renderCityTrend('cityTrendChart', { cityName: '', days: [], overlay: !!state.cityTrendOverlay });
      return;
    }
    CH.renderCityTrend('cityTrendChart', cityTrendData(cityId, state.cityTrendRange));
  }

  function saveCityForm(e) {
    e.preventDefault();
    var name = $('cityName').value.trim();
    if (!name) { toast('请填写城市名称', 'warn'); return; }
    var base = editingCityId ? state.cityById[editingCityId] : null;
    var stamp = appNowIso();
    var city = {
      id: base ? base.id : DB.uid('city'),
      name: name,
      province: $('cityProvince').value.trim(),
      createdAt: base ? base.createdAt : stamp,
      updatedAt: stamp
    };
    DB.saveCity(city).then(function () {
      return loadData();
    }).then(function () {
      editingCityId = null;
      $('cityName').value = '';
      $('cityProvince').value = '';
      $('btnSaveCity').textContent = '添加城市';
      renderCityWeather();
      toast(base ? '城市已更新' : '城市已添加', 'ok');
    }).catch(function (err) {
      console.error('[PJ] 保存城市失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  function saveCityWeatherForm(e) {
    e.preventDefault();
    var cityId = $('weatherCity').value;
    var day = $('weatherDay').value;
    if (!cityId) { toast('请先添加并选择城市', 'warn'); return; }
    if (!day) { toast('请选择日期', 'warn'); return; }
    var highVal = $('weatherHigh').value;
    var lowVal = $('weatherLow').value;
    var hi = highVal === '' ? null : Number(highVal);
    var lo = lowVal === '' ? null : Number(lowVal);
    if ((hi !== null && isNaN(hi)) || (lo !== null && isNaN(lo))) {
      toast('温度格式不正确', 'warn'); return;
    }
    var stamp = appNowIso();
    var item = { cityId: cityId, cityDay: cityId + '|' + day, day: day, high: hi, low: lo, weather: $('weatherText').value.trim() };
    DB.upsertCityWeathers([item]).then(function () {
      return loadData();
    }).then(function () {
      renderCityWeather();
      toast('天气已保存', 'ok');
    }).catch(function (err) {
      console.error('[PJ] 保存天气失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  var CSV_HEADER_ALIASES = {
    city: ['city', '城市', '城市名称'],
    day: ['day', '日期'],
    high: ['high', '最高温', '最高温度'],
    low: ['low', '最低温', '最低温度'],
    weather: ['weather', '天气', '天气状况']
  };

  function splitCsvLine(line, delimiter) {
    var out = [];
    var cur = '';
    var quoted = false;
    for (var i = 0; i < line.length; i += 1) {
      var ch = line.charAt(i);
      if (quoted) {
        if (ch === '"') {
          if (line.charAt(i + 1) === '"') { cur += '"'; i += 1; }
          else quoted = false;
        } else {
          cur += ch;
        }
      } else if (ch === '"') {
        quoted = true;
      } else if (ch === delimiter) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  function detectCsvDelimiter(headerLine) {
    var candidates = [',', ';', '\t'];
    var best = ',';
    var bestScore = -1;
    candidates.forEach(function (d) {
      var parts = splitCsvLine(headerLine, d).map(function (x) { return x.toLowerCase(); });
      var score = 0;
      Object.keys(CSV_HEADER_ALIASES).forEach(function (key) {
        if (CSV_HEADER_ALIASES[key].some(function (alias) { return parts.indexOf(alias) >= 0; })) score += 1;
      });
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  }

  function normalizeCsvHeader(value) {
    return String(value || '').replace(/^\uFEFF/, '').trim().toLowerCase();
  }

  function normalizeWeatherDay(value) {
    var s = String(value || '').trim();
    if (!s) return '';
    var m = s.match(/^(\d{4})[\/\-.年](\d{1,2})[\/\-.月](\d{1,2})/);
    if (m) {
      var y = m[1];
      var mo = m[2].length === 1 ? '0' + m[2] : m[2];
      var d = m[3].length === 1 ? '0' + m[3] : m[3];
      return y + '-' + mo + '-' + d;
    }
    if (/^\d{5}$/.test(s)) {
      var n = Number(s);
      var base = Date.UTC(1899, 11, 30);
      var dt = new Date(base + n * 86400000);
      var y2 = String(dt.getUTCFullYear());
      var mo2 = String(dt.getUTCMonth() + 1).padStart(2, '0');
      var d2 = String(dt.getUTCDate()).padStart(2, '0');
      return y2 + '-' + mo2 + '-' + d2;
    }
    return s.replace(/\s.*$/, '');
  }

  function parseCsvRows(text) {
    var lines = String(text || '').replace(/^\uFEFF/, '').replace(/\r/g, '').split('\n').filter(function (line) { return line.trim(); });
    if (!lines.length) return [];
    var delimiter = detectCsvDelimiter(lines[0]);
    var header = splitCsvLine(lines.shift(), delimiter).map(normalizeCsvHeader);
    var idx = {};
    Object.keys(CSV_HEADER_ALIASES).forEach(function (key) {
      idx[key] = -1;
      CSV_HEADER_ALIASES[key].forEach(function (alias) {
        if (idx[key] < 0) idx[key] = header.indexOf(alias);
      });
    });
    if (idx.city < 0 || idx.day < 0) return [];
    return lines.map(function (line) {
      var parts = splitCsvLine(line, delimiter);
      return {
        city: parts[idx.city] || '',
        day: normalizeWeatherDay(parts[idx.day] || ''),
        high: idx.high >= 0 ? parts[idx.high] : '',
        low: idx.low >= 0 ? parts[idx.low] : '',
        weather: idx.weather >= 0 ? parts[idx.weather] : ''
      };
    });
  }

  function decodeCityWeatherFile(buffer) {
    var bytes = new Uint8Array(buffer || new ArrayBuffer(0));
    if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
      return new TextDecoder('utf-8').decode(bytes.subarray(3));
    }
    if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
      return new TextDecoder('utf-16le').decode(bytes.subarray(2));
    }
    if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
      return new TextDecoder('utf-16be').decode(bytes.subarray(2));
    }

    var utf8Text = '';
    var utf8Ok = true;
    try {
      utf8Text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (err) {
      utf8Ok = false;
    }
    var replacementCount = 0;
    for (var i = 0; i < utf8Text.length; i += 1) {
      if (utf8Text.charCodeAt(i) === 0xFFFD) replacementCount += 1;
    }
    if (utf8Ok && replacementCount === 0) return utf8Text;

    try {
      return new TextDecoder('gb18030').decode(bytes);
    } catch (err) {
      console.warn('[PJ] 当前浏览器不支持 GB18030，回退 UTF-8 解码', err);
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  function readCityWeatherFile(file) {
    if (typeof file.arrayBuffer === 'function') {
      return file.arrayBuffer().then(function (buffer) {
        return decodeCityWeatherFile(buffer);
      });
    }
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '').replace(/^\uFEFF/, '')); };
      reader.onerror = function () { reject(reader.error || new Error('读取文件失败')); };
      reader.readAsText(file);
    });
  }

  function downloadCityWeatherTemplate() {
    var csv = [
      'city,day,high,low,weather',
      '杭州市,2026-12-15,12.5,5.2,晴',
      '杭州市,2026-12-16,10.8,4.1,多云',
      '杭州市,2026-12-17,8.6,3.0,小雨',
      '北京市,2026-12-15,-1.5,-8.0,雪',
      '上海市,2026-12-16,14.0,8.5,阴'
    ].join('\n');
    var blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = '城市天气导入模板.csv';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    toast('CSV 模板已下载', 'ok');
  }

  function previewCityWeatherImport() {
    var input = $('cityWeatherFile');
    var file = input && input.files && input.files[0];
    if (!file) { toast('请先选择 JSON 或 CSV 文件', 'warn'); return; }
    readCityWeatherFile(file).then(function (text) {
      var rows = [];
      var trimmed = text.trim();
      if (trimmed.charAt(0) === '[' || trimmed.charAt(0) === '{') {
        var json = JSON.parse(trimmed);
        rows = Array.isArray(json) ? json : (json.cityWeather || []);
      } else {
        rows = parseCsvRows(text);
      }
      if (!Array.isArray(rows) || !rows.length) {
        throw new Error('未识别到有效天气行。请确认表头包含 city,day 或 城市,日期，且文件保存为 UTF-8 / UTF-16 CSV。');
      }
      if (rows.every(function (r) {
        return !r || !String(r.city || '').trim() || !normalizeWeatherDay(r.day);
      })) {
        throw new Error('识别到表头，但没有有效天气行。请检查日期格式和城市名。');
      }

      var byName = {};
      var cityNameById = {};
      state.cities.forEach(function (c) {
        byName[c.name] = c;
        cityNameById[c.id] = c.name;
      });
      var citiesToCreate = [];
      var seen = {};
      var items = [];
      var existingByKey = {};
      state.cityWeather.forEach(function (w) { existingByKey[w.cityDay] = w; });
      var added = 0;
      var updated = 0;
      var skipped = 0;

      rows.forEach(function (raw) {
        var cityName = String(raw.city || '').trim();
        var day = String(raw.day || '').trim();
        if (!cityName || !/^\d{4}-\d{2}-\d{2}$/.test(day)) { skipped += 1; return; }
        var city = byName[cityName];
        if (!city) {
          city = { id: DB.uid('city'), name: cityName, province: '' };
          byName[cityName] = city;
          cityNameById[city.id] = city.name;
          citiesToCreate.push(city);
        }
        var key = city.id + '|' + day;
        if (seen[key]) { skipped += 1; return; }
        seen[key] = true;
        var hi = raw.high === '' || raw.high === null || raw.high === undefined ? null : Number(raw.high);
        var lo = raw.low === '' || raw.low === null || raw.low === undefined ? null : Number(raw.low);
        if ((hi !== null && isNaN(hi)) || (lo !== null && isNaN(lo))) { skipped += 1; return; }
        var isUpdate = !!existingByKey[key];
        if (isUpdate) updated += 1; else added += 1;
        items.push({
          id: isUpdate ? existingByKey[key].id : DB.uid('cw'),
          cityId: city.id, cityDay: key, day: day, high: hi, low: lo,
          weather: String(raw.weather || '').trim().slice(0, 20),
          createdAt: isUpdate ? (existingByKey[key].createdAt || appNowIso()) : appNowIso(),
          updatedAt: appNowIso()
        });
      });

      pendingCityWeatherImport = { citiesToCreate: citiesToCreate, items: items, added: added, updated: updated, skipped: skipped };
      var preview = $('cityWeatherPreview');
      var hint = $('cityWeatherImportHint');
      clear(preview);
      if (hint) hint.textContent = '预览：新增 ' + added + ' 天，更新 ' + updated + ' 天，跳过 ' + skipped + ' 行。';
      var table = mk('table', 'table');
      var thead = mk('thead');
      var htr = mk('tr');
      ['城市', '日期', '最低温', '最高温', '天气'].forEach(function (label) { htr.appendChild(mk('th', null, label)); });
      thead.appendChild(htr);
      table.appendChild(thead);
      var tbody = mk('tbody');
      items.slice(0, 20).forEach(function (w) {
        var tr = mk('tr');
        var cityName = cityNameById[w.cityId] || w.cityId;
        [cityName, w.day, w.low === null ? '—' : w.low, w.high === null ? '—' : w.high, w.weather || '—'].forEach(function (v) {
          tr.appendChild(mk('td', null, String(v)));
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      preview.appendChild(table);
      preview.hidden = false;
      $('btnConfirmCityWeather').hidden = false;
    }).catch(function (err) {
      console.warn('[PJ] 城市天气导入预览失败', err);
      toast('导入预览失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  function confirmCityWeatherImport() {
    if (!pendingCityWeatherImport) return;
    var pending = pendingCityWeatherImport;
    var chain = pending.citiesToCreate.length ? DB.saveCities(pending.citiesToCreate) : Promise.resolve(null);
    chain.then(function () {
      return DB.upsertCityWeathers(pending.items);
    }).then(function () {
      return loadData();
    }).then(function () {
      pendingCityWeatherImport = null;
      $('cityWeatherFile').value = '';
      $('cityWeatherPreview').hidden = true;
      $('btnConfirmCityWeather').hidden = true;
      renderCityWeather();
      toast('城市天气已导入', 'ok');
    }).catch(function (err) {
      console.error('[PJ] 城市天气导入失败', err);
      toast('导入失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  /* 从统计卡跳照片库：数据管理 → 照片标签 */
  function goPhotoLibrary() {
    state.dataTab = 'photos';
    setView('data');
    setDataTab('photos');
    var scroller = document.querySelector('.main');
    if (scroller) scroller.scrollTop = 0;
  }

  /* 把照片引用展开成「植物 × 照片」条目：共享照片因此会在每株下各出现一次 */
  function photoLibEntries() {
    var out = [];
    state.photos.forEach(function (photo) {
      photoPlantIds(photo).forEach(function (plantId) {
        var plant = findPlant(plantId);
        if (!plant) return;
        out.push({ key: photo.id + '|' + plantId, photo: photo, plantId: plantId, plant: plant });
      });
    });
    out.sort(function (a, b) {
      var ta = new Date(a.photo.takenAt).getTime() || 0;
      var tb = new Date(b.photo.takenAt).getTime() || 0;
      if (tb !== ta) return tb - ta;
      return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
    });
    return out;
  }

  function photoLibFiltered(entries) {
    return entries.filter(function (e) {
      if (state.photoPlant !== 'all' && e.plantId !== state.photoPlant) return false;
      if (state.photoLocation !== 'all') {
        var locId = e.plant.locationId || '';
        if (state.photoLocation === 'none') return !locId;
        return locId === state.photoLocation;
      }
      return true;
    });
  }

  function photoLibFillFilters() {
    var plantSel = $('photoPlantFilter');
    if (plantSel) {
      var cur = state.photoPlant;
      clear(plantSel);
      var allOpt = mk('option', null, '全部植物');
      allOpt.value = 'all';
      plantSel.appendChild(allOpt);
      // 与「我的植物」默认排序一致（sortPrefs.plant）
      sortPlantList(
        state.plants.filter(function (p) { return !p.archived; }),
        sortPrefs.plant || 'name'
      ).forEach(function (p) {
        var o = mk('option', null, p.name);
        o.value = p.id;
        plantSel.appendChild(o);
      });
      if (cur !== 'all' && !findPlant(cur)) cur = 'all';
      plantSel.value = cur;
      state.photoPlant = cur;
    }

    var locSel = $('photoLocationFilter');
    if (locSel) {
      var curLoc = state.photoLocation;
      clear(locSel);
      var allLoc = mk('option', null, '全部地点');
      allLoc.value = 'all';
      locSel.appendChild(allLoc);
      // 与「我的地点」默认排序一致（sortPrefs.location，默认地点固定第一）
      sortLocationList(state.locations, sortPrefs.location || 'name').forEach(function (l) {
        var o = mk('option', null, l.name);
        o.value = l.id;
        locSel.appendChild(o);
      });
      // 「未分配地点」放最后，与植物页 / 记录页的地点下拉一致
      var noneLoc = mk('option', null, '未分配地点');
      noneLoc.value = 'none';
      locSel.appendChild(noneLoc);
      if (curLoc !== 'all' && curLoc !== 'none' && !state.locationById[curLoc]) curLoc = 'all';
      locSel.value = curLoc;
      state.photoLocation = curLoc;
    }
  }

  function photoLibGroups(list) {
    if (state.photoView === 'plant') {
      var byPlant = {};
      var order = [];
      list.forEach(function (e) {
        if (!byPlant[e.plantId]) {
          byPlant[e.plantId] = { title: e.plant.name, items: [] };
          order.push(e.plantId);
        }
        byPlant[e.plantId].items.push(e);
      });
      order.sort(function (a, b) {
        return byPlant[a].title < byPlant[b].title ? -1 : 1;
      });
      return order.map(function (id) { return byPlant[id]; });
    }
    if (state.photoView === 'day') {
      var byDay = {};
      var days = [];
      list.forEach(function (e) {
        var day = ST.dayKey(e.photo.takenAt);
        if (!byDay[day]) {
          byDay[day] = {
            title: ST.fmtDate(e.photo.takenAt) + ' · ' + ST.relativeDay(e.photo.takenAt),
            items: []
          };
          days.push(day);
        }
        byDay[day].items.push(e);
      });
      days.sort(function (a, b) { return a < b ? 1 : -1; });
      return days.map(function (d) { return byDay[d]; });
    }
    return [{ title: '', items: list }];
  }

  function photoTile(entry, index, list) {
    var tile = mk('div', 'photo-tile');
    tile.setAttribute('data-key', entry.key);

    var img = mk('img');
    img.src = PH.urlOfPhoto(entry.photo);
    img.alt = entry.plant.name + ' · ' + ST.fmtDate(entry.photo.takenAt);
    img.loading = 'lazy';
    tile.appendChild(img);

    var cap = mk('div', 'photo-tile-cap');
    var nm = mk('span', 'nm', entry.plant.name);
    nm.title = entry.plant.name;
    cap.appendChild(nm);
    cap.appendChild(mk('span', 'dt', ST.fmtDate(entry.photo.takenAt).slice(5)));
    tile.appendChild(cap);

    var shareCount = photoPlantIds(entry.photo).length;
    if (shareCount > 1) tile.appendChild(mk('span', 'photo-badge', shareCount + ' 株'));

    var check = mk('button', 'photo-check', state.photoSel[entry.key] ? '✓' : '');
    check.type = 'button';
    check.title = '选择这一条';
    check.setAttribute('aria-label', '选择 ' + entry.plant.name + ' 的这张照片');
    check.addEventListener('click', function (ev) {
      ev.stopPropagation();
      togglePhotoSelect(entry.key);
    });
    tile.appendChild(check);

    if (state.photoSel[entry.key]) tile.classList.add('is-checked');

    tile.addEventListener('click', function () {
      openLightbox(list, index, entry.plantId);
    });
    return tile;
  }

  function togglePhotoSelect(key) {
    if (state.photoSel[key]) delete state.photoSel[key];
    else state.photoSel[key] = true;

    var tile = document.querySelector('.photo-tile[data-key="' + key + '"]');
    if (tile) {
      var on = !!state.photoSel[key];
      tile.classList.toggle('is-checked', on);
      var check = tile.querySelector('.photo-check');
      if (check) check.textContent = on ? '✓' : '';
    }
    syncPhotoBulkBar();
  }

  function syncPhotoBulkBar() {
    var selected = Object.keys(state.photoSel).filter(function (k) { return state.photoSel[k]; }).length;
    var keys = state.photoLibKeys || [];
    var btn = $('btnPhotoRemove');
    if (btn) {
      btn.disabled = selected === 0;
      btn.textContent = selected ? ('移除选中（' + selected + ' 条）') : '移除选中';
    }
    var all = $('btnPhotoSelectAll');
    if (all) {
      all.disabled = !keys.length;
      all.textContent = (keys.length && selected >= keys.length) ? '取消全选' : '全选';
    }
  }

  function renderPhotoLibrary() {
    var host = $('photoLibrary');
    if (!host) return;

    var allEntries = photoLibEntries();
    // 修剪已不存在的选择（照片被删 / 植物没了）
    var alive = {};
    allEntries.forEach(function (e) { alive[e.key] = true; });
    Object.keys(state.photoSel).forEach(function (k) {
      if (!alive[k]) delete state.photoSel[k];
    });

    photoLibFillFilters();

    var entries = photoLibFiltered(allEntries);
    state.photoLibKeys = entries.map(function (e) { return e.key; });

    var photoIds = {};
    var fileKeys = {};
    entries.forEach(function (e) {
      photoIds[e.photo.id] = true;
      fileKeys[e.photo.blobHash || ('id:' + e.photo.id)] = true;
    });

    var sub = $('photoLibSub');
    if (sub) {
      sub.textContent = entries.length
        ? ('共 ' + entries.length + ' 条 · ' + Object.keys(photoIds).length + ' 张照片 · ' +
          Object.keys(fileKeys).length + ' 个文件')
        : '还没有照片';
    }

    var empty = $('photoLibEmpty');
    var hint = $('photoLibHint');
    clear(host);

    if (!DB.canPhotos()) {
      if (hint) hint.textContent = '当前浏览器降级为 localStorage，不支持照片，照片库为空。';
      if (empty) empty.hidden = true;
      syncPhotoBulkBar();
      return;
    }

    if (!state.photos.length) {
      if (hint) hint.textContent = '';
      if (empty) empty.hidden = false;
      syncPhotoBulkBar();
      return;
    }

    if (empty) empty.hidden = true;

    if (!entries.length) {
      if (hint) hint.textContent = '当前筛选下没有照片，把植物 / 地点改回「全部」试试。';
      syncPhotoBulkBar();
      return;
    }
    if (hint) hint.textContent = '';

    photoLibGroups(entries).forEach(function (group) {
      var wrap = mk('div', 'photo-group');
      if (group.title) {
        var head = mk('div', 'photo-group-head');
        head.appendChild(mk('strong', null, group.title));
        head.appendChild(mk('span', null, group.items.length + ' 条'));
        wrap.appendChild(head);
      }
      var grid = mk('div', 'photo-grid');
      var list = group.items.map(function (e) { return e.photo; });
      group.items.forEach(function (entry, i) {
        grid.appendChild(photoTile(entry, i, list));
      });
      wrap.appendChild(grid);
      host.appendChild(wrap);
    });

    syncPhotoBulkBar();
  }

  function removeSelectedPhotoRefs() {
    var targets = [];
    var shared = 0;
    Object.keys(state.photoSel).forEach(function (key) {
      if (!state.photoSel[key]) return;
      var idx = key.indexOf('|');
      var photoId = key.slice(0, idx);
      var plantId = key.slice(idx + 1);
      var photo = state.photoById[photoId];
      if (!photo) return;
      var others = photoPlantIds(photo).filter(function (id) { return id !== plantId; });
      if (others.length) shared += 1;
      targets.push({ photoId: photoId, plantId: plantId });
    });

    if (!targets.length) {
      state.photoSel = {};
      syncPhotoBulkBar();
      return;
    }

    confirmDialog(
      '移除照片',
      '将从对应植物移除 ' + targets.length + ' 条照片记录' +
        (shared ? '，其中 ' + shared + ' 条仍被其它植物使用（这些文件会保留）' : '') +
        '。照片文件只有在没有任何植物引用时才会被删除。',
      function () {
        var chain = Promise.resolve();
        var kept = 0;
        targets.forEach(function (t) {
          chain = chain.then(function () {
            return DB.removePhotoRef(t.photoId, t.plantId).then(function (res) {
              if (res && res.remaining) kept += 1;
            }, function (err) {
              console.warn('[PJ] 移除照片引用失败', err);
            });
          });
        });
        chain.then(function () {
          state.photoSel = {};
          toast('已移除 ' + targets.length + ' 条照片记录' +
            (kept ? '，其中 ' + kept + ' 张仍被其它植物使用' : ''), 'ok');
          PH.revokePrefix('thumb:');
          PH.revokePrefix('full:');
          refresh();
        });
      },
      '移除'
    );
  }

  var backupDirHandle = null;

  function refreshBackupDirHint() {
    var hint = $('backupDirHint');
    var clearBtn = $('btnClearBackupDir');
    var setBtn = $('btnSetBackupDir');
    if (!hint) return;
    var supported = typeof window.showDirectoryPicker === 'function' && DB.getMode() === 'idb';
    if (setBtn) setBtn.hidden = !supported;
    if (!supported) {
      hint.textContent = '当前浏览器或存储模式不支持固定备份目录，导出会走浏览器下载。';
      if (clearBtn) clearBtn.hidden = true;
      return;
    }
    if (backupDirHandle) {
      var importPart = typeof window.showOpenFilePicker === 'function' ? '，导入选择默认从该目录打开' : '';
      hint.textContent = '固定备份目录：' + (backupDirHandle.name || '已选择') + '（导出直接写入该文件夹' + importPart + '）';
      if (clearBtn) clearBtn.hidden = false;
      if (setBtn) setBtn.textContent = '重新选择目录';
    } else {
      hint.textContent = '未设置固定备份目录，导出会走浏览器下载。';
      if (clearBtn) clearBtn.hidden = true;
      if (setBtn) setBtn.textContent = '设置备份目录';
    }
  }

  function loadBackupDir() {
    return DB.getBackupDir().then(function (handle) {
      backupDirHandle = handle || null;
      refreshBackupDirHint();
      return backupDirHandle;
    });
  }

  function chooseBackupDir() {
    if (typeof window.showDirectoryPicker !== 'function') {
      toast('当前浏览器不支持选择备份目录', 'warn');
      return;
    }
    window.showDirectoryPicker({ mode: 'readwrite' }).then(function (handle) {
      return DB.setBackupDir(handle).then(function () {
        backupDirHandle = handle;
        refreshBackupDirHint();
        toast('已设置备份目录：' + (handle.name || '已选择'), 'ok');
      });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') return;
      console.error('[PJ] 设置备份目录失败', err);
      toast('设置失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  function clearBackupDir() {
    DB.clearBackupDir().then(function () {
      backupDirHandle = null;
      refreshBackupDirHint();
      toast('已清除固定备份目录', 'ok');
    });
  }

  // 有固定备份目录时，用 showOpenFilePicker 的 startIn 直接打开该目录；否则退回普通文件选择器
  function pickImportFiles() {
    if (backupDirHandle && typeof window.showOpenFilePicker === 'function') {
      window.showOpenFilePicker({
        startIn: backupDirHandle,
        multiple: true,
        types: [{ description: '备份文件', accept: { 'application/json': ['.json'] } }]
      }).then(function (handles) {
        if (!handles || !handles.length) return;
        return Promise.all(handles.map(function (h) { return h.getFile(); })).then(function (files) {
          doImport(files);
        });
      }).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        console.warn('[PJ] 从固定备份目录选择失败，改用默认选择器', err);
        $('importFile').click();
      });
      return;
    }
    $('importFile').click();
  }

  function doExport(kind, triggerBtn) {
    var mode = kind || 'full';
    if (triggerBtn) triggerBtn.disabled = true;
    var busyText = mode === 'data'
      ? '正在导出数据…'
      : (mode === 'full' ? '正在打包完整备份，请稍候…' : '正在打包照片，请稍候…');
    toast(busyText);
    BK.exportBackup(mode, function (done, total) {
      if (total > 0 && done % 60 === 0) toast('已处理照片 ' + done + '/' + total);
    }, backupDirHandle).then(function (res) {
      if (res && res.empty) {
        toast('照片没有变化，无需导出', 'ok');
        return;
      }
      var label = mode === 'data'
        ? '数据包'
        : (mode === 'full' ? '完整备份' : (mode === 'photos' ? '照片包' : '全部照片包'));
      var detail = '';
      if (res.target === 'dir') {
        toast('已导出' + label + detail + '到「' + (backupDirHandle && backupDirHandle.name) + '」：' + res.filename, 'ok');
      } else if (res.fallback) {
        toast('固定目录写入失败，已改为浏览器下载；' + label + detail + '完成：' + PH.formatBytes(res.size), 'warn');
      } else {
        toast(label + detail + '导出完成：' + PH.formatBytes(res.size), 'ok');
      }
      syncExportBadge();
      if (triggerBtn) triggerBtn.disabled = false;
      if (state.view === 'data') renderData();
    }).catch(function (err) {
      console.error('[PJ] 导出失败', err);
      toast('导出失败：' + (err && err.message ? err.message : err), 'error');
      if (triggerBtn) triggerBtn.disabled = false;
      if (state.view === 'data') renderData();
    });
  }

  /* ---------------- 导入：多文件 + 时间戳对比 ---------------- */

  var pendingImport = null;

  function payloadKind(p) {
    if (p && (p.kind === 'data' || p.kind === 'photos' || p.kind === 'full')) return p.kind;
    var hasPhotos = Array.isArray(p.photos) && p.photos.length > 0;
    var hasData = (Array.isArray(p.plants) && p.plants.length) ||
      (Array.isArray(p.logs) && p.logs.length) ||
      (Array.isArray(p.locations) && p.locations.length) ||
      (Array.isArray(p.dailyEnv) && p.dailyEnv.length);
    if (hasPhotos && !hasData) return 'photos';
    return 'full';
  }

  function photoTimeOf(p) {
    var list = [p.photoUpdatedAt, p.exportedAt];
    for (var i = 0; i < list.length; i += 1) {
      var v = list[i];
      if (typeof v === 'string' && v) {
        var t = Date.parse(v);
        if (!isNaN(t)) return new Date(t).toISOString();
      }
    }
    return '';
  }

  var IMPORT_LOG_LABELS = { water: '浇水', fertilize: '施肥', repot: '换盆', prune: '修剪', temp: '温度', note: '笔记' };

  function importKeyOf(field, raw) {
    if (!raw || typeof raw !== 'object') return '';
    if (field === 'plants' || field === 'locations' || field === 'cities' || field === 'logs') {
      return typeof raw.id === 'string' && raw.id ? raw.id : '';
    }
    if (field === 'cityWeather') {
      if (typeof raw.cityDay === 'string' && raw.cityDay) return raw.cityDay;
      return (raw.cityId && raw.day) ? raw.cityId + '|' + raw.day : '';
    }
    if (field === 'dailyEnv') {
      if (typeof raw.locationDay === 'string' && raw.locationDay) return raw.locationDay;
      return (raw.locationId && raw.day) ? raw.locationId + '|' + raw.day : '';
    }
    return '';
  }

  function importRecordName(field, raw) {
    if (!raw || typeof raw !== 'object') return '';
    if (field === 'plants' || field === 'locations' || field === 'cities') return raw.name || '';
    if (field === 'cityWeather') {
      var parts = [];
      if (raw.day) parts.push(String(raw.day).slice(5));
      if (raw.weather) parts.push(raw.weather);
      return parts.join(' ') || (raw.day || '');
    }
    if (field === 'dailyEnv') return raw.day ? String(raw.day).slice(5) : '';
    if (field === 'logs') {
      var label = IMPORT_LOG_LABELS[raw.type] || raw.type || '记录';
      var d = raw.at ? String(raw.at).slice(0, 10) : '';
      return d ? label + ' ' + d.slice(5) : label;
    }
    return '';
  }

  function importPhotoName(raw) {
    if (!raw) return '';
    var d = raw.takenAt ? String(raw.takenAt).slice(0, 10) : '';
    var note = raw.note ? String(raw.note).slice(0, 20) : '';
    if (note && d) return note + ' ' + d.slice(5);
    if (note) return note;
    if (d) return d.slice(5);
    return raw.id ? String(raw.id).slice(0, 12) : '';
  }

  // 多选多个数据包（完整备份 / 仅数据）时，按导出时间从旧到新合并记录：后导出的同 key 记录覆盖旧值
  function mergeDataPayloads(items) {
    var packs = [];
    items.forEach(function (it, idx) {
      if (it.kind === 'photos') return;
      var t = Date.parse(BK.dataTimeOf(it.payload) || it.payload.exportedAt || '') || 0;
      packs.push({ t: t, idx: idx, item: it });
    });
    packs.sort(function (a, b) { return a.t - b.t || a.idx - b.idx; });
    if (!packs.length) return { payload: null, dataTime: '', packCount: 0 };
    var merged = {
      app: 'plant-journal',
      schema: BK.SCHEMA,
      kind: 'full',
      exportedAt: '',
      dataUpdatedAt: '',
      sortDefaults: undefined,
      plants: [], locations: [], cities: [], cityWeather: [], dailyEnv: [], logs: [], photos: []
    };
    ['locations', 'plants', 'cities', 'cityWeather', 'dailyEnv', 'logs'].forEach(function (field) {
      var map = {};
      var order = [];
      packs.forEach(function (p) {
        var arr = p.item.payload[field];
        if (!Array.isArray(arr)) return;
        arr.forEach(function (raw) {
          var key = importKeyOf(field, raw);
          if (!key) return;
          if (!Object.prototype.hasOwnProperty.call(map, key)) order.push(key);
          map[key] = raw;
        });
      });
      merged[field] = order.map(function (k) { return map[k]; });
    });
    var latest = packs[packs.length - 1].item.payload;
    merged.kind = latest.kind === 'data' ? 'data' : 'full';
    merged.exportedAt = latest.exportedAt || '';
    merged.dataUpdatedAt = BK.dataTimeOf(latest) || '';
    packs.forEach(function (p) {
      if (p.item.payload.sortDefaults) merged.sortDefaults = p.item.payload.sortDefaults;
    });
    return { payload: merged, dataTime: BK.dataTimeOf(latest) || '', packCount: packs.length };
  }

  // 合并所有选中文件里的照片引用：同 id 合并 plantIds，其余字段取 takenAt 较新的那条
  function mergePhotoRefs(items) {
    var map = {};
    var order = [];
    items.forEach(function (it) {
      var arr = Array.isArray(it.payload.photos) ? it.payload.photos : [];
      arr.forEach(function (raw) {
        if (!raw || typeof raw !== 'object') return;
        var id = typeof raw.id === 'string' && raw.id ? raw.id : '';
        if (!id) return;
        var prev = map[id];
        if (!prev) {
          map[id] = JSON.parse(JSON.stringify(raw));
          order.push(id);
          return;
        }
        var next = JSON.parse(JSON.stringify(raw));
        var ids = [];
        [prev, next].forEach(function (p) {
          var list = Array.isArray(p.plantIds) && p.plantIds.length ? p.plantIds : (p.plantId ? [p.plantId] : []);
          list.forEach(function (pid) {
            if (typeof pid === 'string' && pid && ids.indexOf(pid) < 0) ids.push(pid);
          });
        });
        var newer = String(next.takenAt || '') >= String(prev.takenAt || '') ? next : prev;
        var older = newer === next ? prev : next;
        var merged = Object.assign({}, older, newer);
        if (ids.length) {
          merged.plantIds = ids;
          if (!merged.plantId || ids.indexOf(merged.plantId) < 0) merged.plantId = ids[0];
        }
        if (!merged.note && older.note) merged.note = older.note;
        if (!merged.blobHash && older.blobHash) merged.blobHash = older.blobHash;
        map[id] = merged;
      });
    });
    return order.map(function (k) { return map[k]; });
  }

  // 合并所有选中文件里的照片文件（photoBlobs），按内容 hash 去重
  function mergePhotoBlobs(items) {
    var map = {};
    items.forEach(function (it) {
      var arr = Array.isArray(it.payload.photoBlobs) ? it.payload.photoBlobs : [];
      arr.forEach(function (raw) {
        if (!raw || typeof raw !== 'object') return;
        var hash = typeof raw.hash === 'string' ? raw.hash : '';
        if (!hash || !raw.data || typeof raw.data !== 'string') return;
        var prev = map[hash];
        if (!prev) { map[hash] = raw; return; }
        if ((!prev.thumb || typeof prev.thumb !== 'string') && raw.thumb && typeof raw.thumb === 'string') {
          map[hash] = raw;
        }
      });
    });
    return Object.keys(map).map(function (k) { return map[k]; });
  }

  function doImport(files) {
    var list = Array.prototype.slice.call(files || []);
    if (!list.length) return;

    var reads = list.map(function (file) {
      return BK.readFile(file).then(function (text) {
        var payload;
        try {
          payload = JSON.parse(text);
        } catch (err) {
          throw new Error(file.name + ' 不是合法的 JSON');
        }
        BK.validate(payload);
        return { name: file.name, payload: payload, kind: payloadKind(payload) };
      });
    });

    Promise.all(reads).then(function (items) {
      var dataMerged = mergeDataPayloads(items);
      var photos = mergePhotoRefs(items);
      var photoBlobs = mergePhotoBlobs(items);
      var photoTime = 0;
      items.forEach(function (it) {
        if (it.kind === 'data') return;
        var t = Date.parse(photoTimeOf(it.payload) || '') || 0;
        if (t > photoTime) photoTime = t;
      });
      pendingImport = {
        items: items,
        dataPayload: dataMerged.payload,
        dataTime: dataMerged.dataTime,
        dataPackCount: dataMerged.packCount,
        photos: photos,
        photoBlobs: photoBlobs,
        photosForImport: photos,
        photoTime: photoTime ? new Date(photoTime).toISOString() : '',
        photoCount: items.reduce(function (n, it) {
          return n + (Array.isArray(it.payload.photos) ? it.payload.photos.length : 0);
        }, 0),
        scan: null
      };
      return fillImportPlan();
    }).catch(function (err) {
      $('importHint').textContent = '导入失败：' + (err && err.message ? err.message : err);
      toast('导入失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  // 扫描：按 key 对比所选文件与本机，统计新增 / 已存在，并检查照片文件与植物关联
  function scanImportPlan(plan, local, localBlobs) {
    var scan = {
      data: { hasData: !!plan.dataPayload, newTotal: 0, dupTotal: 0, groups: [] },
      photos: {
        total: plan.photos.length,
        newCount: 0, dupCount: 0,
        newFiles: 0, dupFiles: 0,
        newNames: [], dupNames: [],
        missingFileCount: 0, missingFileNames: [],
        missingPlantCount: 0, missingPlantNames: [],
        usable: []
      },
      targetPlantIds: {}
    };
    (local.plants || []).forEach(function (p) {
      if (p && typeof p.id === 'string' && p.id) scan.targetPlantIds[p.id] = true;
    });
    if (plan.dataPayload && Array.isArray(plan.dataPayload.plants)) {
      plan.dataPayload.plants.forEach(function (p) {
        if (p && typeof p.id === 'string' && p.id) scan.targetPlantIds[p.id] = true;
      });
    }

    if (plan.dataPayload) {
      var cats = [
        { field: 'locations', label: '地点', unit: '个' },
        { field: 'plants', label: '植物', unit: '株' },
        { field: 'cities', label: '城市', unit: '个' },
        { field: 'cityWeather', label: '城市天气', unit: '条' },
        { field: 'dailyEnv', label: '每日环境', unit: '天' },
        { field: 'logs', label: '养护记录', unit: '条' }
      ];
      cats.forEach(function (cat) {
        var localMap = {};
        (local[cat.field] || []).forEach(function (raw) {
          var k = importKeyOf(cat.field, raw);
          if (k) localMap[k] = true;
        });
        var incoming = Array.isArray(plan.dataPayload[cat.field]) ? plan.dataPayload[cat.field] : [];
        var newNames = [];
        var dupNames = [];
        var newCount = 0;
        var dupCount = 0;
        incoming.forEach(function (raw) {
          var key = importKeyOf(cat.field, raw);
          if (!key) return;
          var nm = importRecordName(cat.field, raw);
          if (localMap[key]) {
            dupCount += 1;
            if (dupNames.length < 20) dupNames.push(nm || key);
          } else {
            newCount += 1;
            if (newNames.length < 20) newNames.push(nm || key);
          }
        });
        if (incoming.length) {
          scan.data.groups.push({
            field: cat.field, label: cat.label, unit: cat.unit,
            newCount: newCount, dupCount: dupCount,
            newNames: newNames, dupNames: dupNames
          });
          scan.data.newTotal += newCount;
          scan.data.dupTotal += dupCount;
        }
      });
    }

    var localPhotoIds = {};
    (local.photos || []).forEach(function (p) { if (p && p.id) localPhotoIds[p.id] = true; });
    // 只认真实存在的文件：photoBlobs 表里有 blob 数据才算已保存；不能拿 photos 引用上的 blobHash 充数（旧导入可能只有引用没有文件）
    var localBlobMap = {};
    (localBlobs || []).forEach(function (b) {
      if (b && b.hash && (b.blob || b.thumbBlob)) localBlobMap[b.hash] = true;
    });
    var incomingBlobMap = {};
    (plan.photoBlobs || []).forEach(function (b) { if (b && b.hash) incomingBlobMap[b.hash] = true; });

    var usable = [];
    (plan.photos || []).forEach(function (raw) {
      if (!raw || typeof raw !== 'object') return;
      var id = typeof raw.id === 'string' && raw.id ? raw.id : '';
      if (!id) return;
      var dup = !!localPhotoIds[id];
      var blobHash = typeof raw.blobHash === 'string' ? raw.blobHash : '';
      var hasInline = !blobHash && typeof raw.data === 'string' && raw.data.length > 0;
      var hasBlob = !!blobHash && (!!incomingBlobMap[blobHash] || !!localBlobMap[blobHash]);
      var hasFile = hasInline || hasBlob;
      var nm = importPhotoName(raw);

      if (dup) {
        scan.photos.dupCount += 1;
        if (scan.photos.dupNames.length < 20) scan.photos.dupNames.push(nm || id);
      } else {
        scan.photos.newCount += 1;
        if (scan.photos.newNames.length < 20) scan.photos.newNames.push(nm || id);
      }
      if (!hasFile) {
        scan.photos.missingFileCount += 1;
        if (scan.photos.missingFileNames.length < 20) scan.photos.missingFileNames.push(nm || id);
        return;
      }
      if (!dup) {
        var pids = Array.isArray(raw.plantIds) && raw.plantIds.length ? raw.plantIds
          : (raw.plantId ? [raw.plantId] : []);
        var matched = pids.some(function (pid) { return !!pid && !!scan.targetPlantIds[pid]; });
        if (!matched) {
          scan.photos.missingPlantCount += 1;
          if (scan.photos.missingPlantNames.length < 20) scan.photos.missingPlantNames.push(nm || id);
        }
      }
      usable.push(raw);
    });
    scan.photos.usable = usable;

    if (usable.length) {
      var usedHashes = {};
      usable.forEach(function (p) { if (p && p.blobHash) usedHashes[p.blobHash] = true; });
      (plan.photoBlobs || []).forEach(function (b) {
        if (!b || !b.hash || !usedHashes[b.hash]) return;
        if (localBlobMap[b.hash]) scan.photos.dupFiles += 1;
        else scan.photos.newFiles += 1;
      });
    }
    return scan;
  }

  function renderImportScan(scan) {
    var newList = $('importNewList');
    var dupList = $('importDupList');
    if (!newList || !dupList) return;
    clear(newList);
    clear(dupList);

    function addRow(host, label, count, unit, names) {
      var li = mk('li');
      li.appendChild(mk('b', null, label + ' ' + count + (unit ? ' ' + unit : '')));
      if (names && names.length) {
        var span = mk('span', 'names');
        span.textContent = names.slice(0, 3).join('、') + (names.length > 3 ? ' 等' : '');
        li.appendChild(span);
      }
      host.appendChild(li);
    }

    var hasNew = false;
    scan.data.groups.forEach(function (g) {
      if (g.newCount > 0) {
        hasNew = true;
        addRow(newList, g.label, g.newCount, g.unit, g.newNames);
      }
    });
    if (scan.photos.newCount > 0) {
      hasNew = true;
      addRow(newList, '照片', scan.photos.newCount, '张', scan.photos.newNames);
    }
    if (!hasNew) newList.appendChild(mk('li', 'import-scan-empty', '没有新增项（所选文件中的记录本机都已存在）'));

    var hasDup = false;
    scan.data.groups.forEach(function (g) {
      if (g.dupCount > 0) {
        hasDup = true;
        addRow(dupList, g.label, g.dupCount, g.unit, g.dupNames);
      }
    });
    if (scan.photos.dupCount > 0) {
      hasDup = true;
      addRow(dupList, '照片', scan.photos.dupCount, '张', scan.photos.dupNames);
    }
    if (!hasDup) dupList.appendChild(mk('li', 'import-scan-empty', '没有重复项（所选文件中的记录本机都没有）'));

    var totalNew = scan.data.newTotal + scan.photos.newCount;
    var totalDup = scan.data.dupTotal + scan.photos.dupCount;
    $('importNewTag').textContent = '新增 ' + totalNew + ' 项';
    $('importDupTag').textContent = '已有 ' + totalDup + ' 项';

    var warnings = [];
    if (scan.photos.missingFileCount > 0) {
      warnings.push('有 ' + scan.photos.missingFileCount + ' 张照片缺少可用的图片文件（所选文件没带对应数据，本机也没有保存文件），导入时会跳过或无法修复。');
    }
    if (scan.photos.missingPlantCount > 0) {
      warnings.push('有 ' + scan.photos.missingPlantCount + ' 张新照片关联的植物不在本机或所选数据中，导入时可能被跳过；请同时勾选对应的数据包。');
    }
    var warnEl = $('importScanWarn');
    if (warnEl) {
      if (warnings.length) {
        warnEl.hidden = false;
        warnEl.textContent = '提示：' + warnings.join(' ');
      } else {
        warnEl.hidden = true;
        warnEl.textContent = '';
      }
    }
  }

  function applyImportRow(kind, available, fileTime, localTime, note, tagText, tagClass, checked) {
    var pick = kind === 'data' ? $('importDataPick') : $('importPhotoPick');
    var times = kind === 'data' ? $('importDataTimes') : $('importPhotoTimes');
    var tag = kind === 'data' ? $('importDataTag') : $('importPhotoTag');
    if (!pick || !times || !tag) return;
    pick.disabled = !available;
    if (!available) {
      pick.checked = false;
      times.textContent = '本次未选择' + (kind === 'data' ? '数据包' : '照片包');
      tag.textContent = '—';
      tag.className = 'sync-tag is-same';
      return;
    }
    times.textContent = '文件 ' + (fileTime ? ST.fmtDateTime(fileTime) : '—') +
      ' / 本地 ' + (localTime ? ST.fmtDateTime(localTime) : (kind === 'data' ? '暂无数据' : '暂无照片')) +
      (note ? ' · ' + note : '');
    pick.checked = !!checked;
    tag.textContent = tagText || '—';
    tag.className = 'sync-tag ' + (tagClass || 'is-same');
  }

  function fillImportPlan() {
    var plan = pendingImport;
    if (!plan) return;
    var names = plan.items.map(function (it) {
      var label = it.kind === 'photos' ? '照片' : (it.kind === 'data' ? '数据' : '全量');
      return it.name + '（' + label + '）';
    }).join('、');
    $('importModeText').textContent = '已读取并扫描 ' + plan.items.length + ' 个文件：' + names +
      '。请确认以下新增 / 重复项，再选择「合并导入」或「覆盖导入」。';

    Promise.all([
      DB.dumpAll(),
      DB.listPhotoBlobs ? DB.listPhotoBlobs().catch(function () { return []; }) : Promise.resolve([]),
      DB.getDataUpdatedAt(),
      DB.getPhotoUpdatedAt()
    ]).then(function (res) {
      var local = res[0] || {};
      var localBlobs = res[1] || [];
      var localData = res[2] || '';
      var localPhoto = res[3] || '';
      var scan = scanImportPlan(plan, local, localBlobs);
      plan.scan = scan;
      plan.photosForImport = scan.photos.usable;
      renderImportScan(scan);

      // 数据行
      if (plan.dataPayload) {
        var ft = plan.dataTime ? Date.parse(plan.dataTime) : 0;
        var lt = localData ? Date.parse(localData) : 0;
        var dataNewer = !lt || !ft || ft > lt + 1000;
        var dataNote = '新增 ' + scan.data.newTotal + ' 项、已存在 ' + scan.data.dupTotal + ' 项' +
          (plan.dataPackCount > 1 ? '（已合并 ' + plan.dataPackCount + ' 个数据文件）' : '');
        var dataTag = '—';
        var dataCls = 'is-same';
        if (scan.data.newTotal > 0) { dataTag = '新增 ' + scan.data.newTotal + ' 项'; dataCls = 'is-new'; }
        else if (scan.data.dupTotal > 0) { dataTag = '已有 ' + scan.data.dupTotal + ' 项'; dataCls = 'is-old'; }
        applyImportRow('data', true, plan.dataTime, localData, dataNote, dataTag, dataCls,
          scan.data.newTotal > 0 || dataNewer);
      } else {
        applyImportRow('data', false);
      }

      // 照片行
      if (plan.photos.length) {
        var ftp = plan.photoTime ? Date.parse(plan.photoTime) : 0;
        var ltp = localPhoto ? Date.parse(localPhoto) : 0;
        var photoNewer = !ltp || !ftp || ftp > ltp + 1000;
        var photoNote = '含 ' + plan.photos.length + ' 张（新增 ' + scan.photos.newCount +
          '、已有 ' + scan.photos.dupCount + '）';
        if (scan.photos.newFiles || scan.photos.dupFiles) {
          photoNote += '，图片文件新增 ' + scan.photos.newFiles + ' 个、已有 ' + scan.photos.dupFiles + ' 个';
        }
        var pTag = '—';
        var pCls = 'is-same';
        if (scan.photos.newCount > 0) { pTag = '新增 ' + scan.photos.newCount + ' 张'; pCls = 'is-new'; }
        else if (scan.photos.newFiles > 0) { pTag = '补文件 ' + scan.photos.newFiles + ' 个'; pCls = 'is-new'; }
        else if (scan.photos.dupCount > 0) { pTag = '已有 ' + scan.photos.dupCount + ' 张'; pCls = 'is-old'; }
        applyImportRow('photo', true, plan.photoTime, localPhoto, photoNote, pTag, pCls,
          scan.photos.newCount > 0 || scan.photos.newFiles > 0 || photoNewer);
      } else {
        applyImportRow('photo', false);
      }

      openModal('modalImportMode');
    }).catch(function (err) {
      console.error('[PJ] 导入扫描失败', err);
      $('importHint').textContent = '导入扫描失败：' + (err && err.message ? err.message : err);
    });
  }

  function runImport(mode) {
    var plan = pendingImport;
    if (!plan) return;

    var withData = !!$('importDataPick').checked && !$('importDataPick').disabled;
    var withPhotos = !!$('importPhotoPick').checked && !$('importPhotoPick').disabled;
    if (!withData && !withPhotos) {
      toast('请至少勾选一项要导入的内容', 'warn');
      return;
    }
    closeModal('modalImportMode');

    var photos = withPhotos ? (plan.photosForImport || plan.photos || []) : [];
    var usedHashes = {};
    photos.forEach(function (p) { if (p && p.blobHash) usedHashes[p.blobHash] = true; });
    var photoBlobs = withPhotos
      ? (plan.photoBlobs || []).filter(function (b) { return b && b.hash && usedHashes[b.hash]; })
      : [];
    var missingFileSkipped = (withPhotos && plan.scan && plan.scan.photos)
      ? (plan.scan.photos.missingFileCount || 0)
      : 0;

    var payload;
    if (withData && plan.dataPayload) {
      payload = Object.assign({}, plan.dataPayload);
      payload.photos = withPhotos ? photos : [];
      payload.photoBlobs = photoBlobs;
      if (withPhotos && plan.photoTime) payload.photoUpdatedAt = plan.photoTime;
    } else {
      payload = {
        app: 'plant-journal',
        schema: BK.SCHEMA,
        kind: 'photos',
        exportedAt: plan.photoTime || new Date().toISOString(),
        photoUpdatedAt: plan.photoTime || '',
        plants: [],
        locations: [],
        cities: [],
        cityWeather: [],
        dailyEnv: [],
        logs: [],
        photos: photos,
        photoBlobs: photoBlobs
      };
    }

    var proceed = function () {
      $('importHint').textContent = '正在导入，请稍候…';
      BK.importBackup(payload, mode, null, { withData: withData, withPhotos: withPhotos }).then(function (summary) {
        var parts = [];
        if (summary.withData) {
          parts.push('数据：植物 ' + summary.plants + '、地点 ' + (summary.locations || 0) +
            '、环境 ' + (summary.dailyEnv || 0) + ' 天、记录 ' + summary.logs + ' 条');
          if (summary.sortDefaultsRestored) parts.push('含默认排序');
        }
        if (summary.withPhotos) {
          parts.push('照片：新增 ' + (summary.photosAdded || 0) + ' 张' +
            (summary.photosSkipped ? '，已存在 ' + summary.photosSkipped + ' 张' : ''));
          if (summary.photoFiles !== undefined) {
            parts.push('图片文件：写入 ' + summary.photoFiles + ' 个');
          }
        }
        var skipped = summary.skippedPlants + summary.skippedLocations + summary.skippedEnv +
          summary.skippedLogs + summary.skippedPhotos;
        if (skipped) parts.push('跳过异常条目 ' + skipped);
        if (missingFileSkipped) parts.push('另有 ' + missingFileSkipped + ' 张缺图片文件的照片已跳过');
        if (summary.photoUnsupported) parts.push('当前模式不支持照片，已跳过');
        var resultText = '导入完成（' + (mode === 'overwrite' ? '覆盖' : '合并') + '）：' + parts.join('；');
        toast('导入完成', 'ok');
        pendingImport = null;
        PH.revokePrefix('thumb:');
        PH.revokePrefix('full:');
        defaultLocationApplied = false;
        sortPrefsLoaded = false;
        // renderData 会重置 importHint，刷新完成后再写回结果
        refresh().then(function () {
          $('importHint').textContent = resultText;
        });
      }).catch(function (err) {
        console.error('[PJ] 导入失败', err);
        $('importHint').textContent = '导入失败：' + (err && err.message ? err.message : err);
        toast('导入失败', 'error');
      });
    };

    // 导入数据且文件更旧时，先给一次确认（照片不受影响）
    if (withData && plan.dataTime) {
      DB.getDataUpdatedAt().then(function (localTime) {
        var ft = Date.parse(plan.dataTime);
        var lt = localTime ? Date.parse(localTime) : 0;
        if (!lt || isNaN(ft) || ft >= lt) {
          proceed();
          return;
        }
        var heads = '备份的数据时间（' + ST.fmtDateTime(plan.dataTime) + '）早于本机当前数据（' +
          ST.fmtDateTime(localTime) + '）。';
        if (mode === 'overwrite') {
          confirmDialog('备份比本机数据旧', heads + '覆盖会先清空本机文字数据（植物 / 地点 / 城市天气 / 环境 / 记录），再写入这份更旧的数据，本机较新的改动会丢失（本机照片不会被清空）。建议先导出当前数据。', proceed, '仍然覆盖导入');
        } else {
          confirmDialog('备份比本机数据旧', heads + '合并会用备份中同 id 的重复项更新本机（植物资料、地点环境、养护记录等），可能覆盖较新的修改；本机新增的记录会保留。建议先导出当前数据。', proceed, '仍然合并导入');
        }
      }).catch(function () {
        proceed();
      });
      return;
    }

    proceed();
  }

  function doLoadSample() {
    confirmDialog('载入示例数据', '将清空当前全部数据，写入 4 株示例植物与约 70 天的养护记录（含示意图）。建议先导出备份。', function () {
      toast('正在生成示例数据…');
      SAMPLE.load().then(function (res) {
        toast('示例数据已载入：' + res.plants + ' 株 / ' + (res.locations || 0) + ' 个地点 / ' +
          (res.dailyEnv || 0) + ' 天环境 / ' + res.logs + ' 条记录', 'ok');
        PH.revokePrefix('thumb:');
        PH.revokePrefix('full:');
        return refresh();
      }).catch(function (err) {
        console.error('[PJ] 示例数据失败', err);
        toast('载入失败：' + (err && err.message ? err.message : err), 'error');
      });
    }, '载入');
  }

  /* ================= 植物表单 ================= */

  var editingPlantId = null;

  function fillPlantLocationSelect(selectedId) {
    var sel = $('plantLocationId');
    clear(sel);
    var none = mk('option', null, '未指定地点');
    none.value = '';
    sel.appendChild(none);
    sortLocationList(state.locations, state.filters.locSort || 'name').forEach(function (l) {
      var o = mk('option', null, l.name);
      o.value = l.id;
      sel.appendChild(o);
    });
    var add = mk('option', null, '+ 新建地点…');
    add.value = '__new';
    sel.appendChild(add);

    if (selectedId && state.locationById[selectedId]) sel.value = selectedId;
    else if (selectedId === '__new') sel.value = '__new';
    else sel.value = '';
  }

  function toggleNewLocationInput(show) {
    $('plantLocationNewWrap').hidden = !show;
    if (show) setTimeout(function () { $('plantLocationNew').focus(); }, 30);
    else $('plantLocationNew').value = '';
  }

  /* ---------- 养护周期规则：表单读写 ---------- */

  var MAX_BANDS = 6;

  // 温度分档按温度从低到高排序：只填上限时视为最低温（冷档在前），只填下限时按其下限，未填温度排最后
  function sortBandsByTemp(bands) {
    function rank(b) {
      var min = b && b.tempMin !== null && b.tempMin !== undefined ? Number(b.tempMin) : null;
      var max = b && b.tempMax !== null && b.tempMax !== undefined ? Number(b.tempMax) : null;
      if (min === null && max === null) return [Infinity, Infinity];
      return [min === null ? -Infinity : min, max === null ? Infinity : max];
    }
    return (bands || []).slice().sort(function (a, b) {
      var ra = rank(a);
      var rb = rank(b);
      if (ra[0] !== rb[0]) return ra[0] - rb[0];
      return ra[1] - rb[1];
    });
  }

  function ruleNum(el) {
    if (!el) return null;
    var raw = String(el.value === undefined || el.value === null ? '' : el.value).trim();
    if (!raw) return null;
    var n = parseFloat(raw);
    return isNaN(n) ? null : n;
  }

  function ruleRangeError(min, max, label, limit) {
    if (min !== null && (min < 0 || min > limit)) return label + '不能超出 0–' + limit;
    if (max !== null && (max < 0 || max > limit)) return label + '不能超出 0–' + limit;
    if (min !== null && max !== null && min > max) return label + '的最短天数不能大于最长天数';
    return '';
  }

  function addBandRow(band) {
    var host = $('plantBands');
    if (!host) return;
    if (host.children.length >= MAX_BANDS) {
      toast('温度分档最多 ' + MAX_BANDS + ' 条', 'warn');
      return;
    }
    var data = band || {};
    var row = mk('div', 'band-row');

    function cell(label, key, placeholder, extraCls) {
      var wrap = mk('label', 'band-field band-temp' + (extraCls ? ' ' + extraCls : ''));
      var input = mk('input');
      input.type = 'number';
      input.step = '0.1';
      input.min = '-20';
      input.max = '60';
      input.setAttribute('inputmode', 'decimal');
      input.placeholder = placeholder;
      input.setAttribute('aria-label', label);
      input.setAttribute('data-k', key);
      var v = data[key];
      if (v !== null && v !== undefined && v !== '') input.value = String(v);
      wrap.appendChild(input);
      return wrap;
    }

    function rangeCell(label, keyMin, keyMax, extraCls) {
      var short = label.replace('（天）', '');
      var wrap = mk('label', 'band-field band-range' + (extraCls ? ' ' + extraCls : ''));
      wrap.setAttribute('data-label', short);
      var box = mk('div', 'range-inputs');
      box.appendChild(cellInput(keyMin, '短', short + '周期最短天数'));
      box.appendChild(mk('span', 'range-dash', '–'));
      box.appendChild(cellInput(keyMax, '长', short + '周期最长天数'));
      wrap.appendChild(box);
      return wrap;
    }

    function cellInput(key, placeholder, ariaLabel) {
      var input = mk('input');
      input.type = 'number';
      input.step = '1';
      input.min = '0';
      input.max = '365';
      input.setAttribute('inputmode', 'decimal');
      input.placeholder = placeholder;
      input.setAttribute('aria-label', ariaLabel);
      input.setAttribute('data-k', key);
      var v = data[key];
      if (v !== null && v !== undefined && v !== '') input.value = String(v);
      return input;
    }

    row.appendChild(cell('温度下限 ℃', 'tempMin', '下限', 'band-tmin'));
    row.appendChild(cell('温度上限 ℃', 'tempMax', '上限', 'band-tmax'));
    row.appendChild(rangeCell('浇水（天）', 'waterMin', 'waterMax', 'band-water'));
    row.appendChild(rangeCell('施肥（天）', 'fertMin', 'fertMax', 'band-fert'));

    var del = mk('button', 'icon-btn band-del', '✕');
    del.type = 'button';
    del.title = '删除该分档';
    del.addEventListener('click', function () {
      if (row.parentNode) row.parentNode.removeChild(row);
    });
    row.appendChild(del);

    host.appendChild(row);
  }

  function fillPlantRules(plant) {
    var water = plant && plant.waterRule ? plant.waterRule : null;
    var fert = plant && plant.fertRule ? plant.fertRule : null;
    $('plantWaterMin').value = water && water.minDays !== null && water.minDays !== undefined ? water.minDays : '';
    $('plantWaterMax').value = water && water.maxDays !== null && water.maxDays !== undefined ? water.maxDays : '';
    $('plantFertMin').value = fert && fert.minDays !== null && fert.minDays !== undefined ? fert.minDays : '';
    $('plantFertMax').value = fert && fert.maxDays !== null && fert.maxDays !== undefined ? fert.maxDays : '';

    var host = $('plantBands');
    clear(host);
    var wBands = water && Array.isArray(water.bands) ? water.bands : [];
    var fBands = fert && Array.isArray(fert.bands) ? fert.bands : [];
    var count = Math.min(Math.max(wBands.length, fBands.length), MAX_BANDS);
    var rows = [];
    for (var i = 0; i < count; i += 1) {
      var w = wBands[i] || {};
      var f = fBands[i] || {};
      rows.push({
        tempMin: w.tempMin !== undefined && w.tempMin !== null ? w.tempMin : f.tempMin,
        tempMax: w.tempMax !== undefined && w.tempMax !== null ? w.tempMax : f.tempMax,
        waterMin: w.minDays,
        waterMax: w.maxDays,
        fertMin: f.minDays,
        fertMax: f.maxDays
      });
    }
    sortBandsByTemp(rows).forEach(function (row) { addBandRow(row); });
  }

  // 读取并校验温度分档，返回 { bands: [...], error: '' }
  function readBands() {
    var host = $('plantBands');
    var rows = host ? host.children : [];
    var bands = [];
    var error = '';
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      var val = function (key) {
        var el = row.querySelector('[data-k="' + key + '"]');
        return ruleNum(el);
      };
      var tempMin = val('tempMin');
      var tempMax = val('tempMax');
      var waterMin = val('waterMin');
      var waterMax = val('waterMax');
      var fertMin = val('fertMin');
      var fertMax = val('fertMax');
      var blank = tempMin === null && tempMax === null &&
        waterMin === null && waterMax === null && fertMin === null && fertMax === null;
      if (blank) continue;

      if (tempMin !== null && (tempMin < -20 || tempMin > 60)) { error = '第 ' + (i + 1) + ' 档温度下限应在 -20–60℃'; break; }
      if (tempMax !== null && (tempMax < -20 || tempMax > 60)) { error = '第 ' + (i + 1) + ' 档温度上限应在 -20–60℃'; break; }
      if (tempMin !== null && tempMax !== null && tempMin >= tempMax) { error = '第 ' + (i + 1) + ' 档温度下限应小于上限'; break; }
      error = ruleRangeError(waterMin, waterMax, '第 ' + (i + 1) + ' 档浇水周期', 365);
      if (error) break;
      error = ruleRangeError(fertMin, fertMax, '第 ' + (i + 1) + ' 档施肥周期', 365);
      if (error) break;

      bands.push({
        tempMin: tempMin,
        tempMax: tempMax,
        waterMin: waterMin,
        waterMax: waterMax,
        fertMin: fertMin,
        fertMax: fertMax
      });
    }
    return { bands: sortBandsByTemp(bands), error: error };
  }

  function buildRule(baseMin, baseMax, bands, keyMin, keyMax) {
    var out = { bands: [] };
    if (baseMin !== null) out.minDays = baseMin;
    if (baseMax !== null) out.maxDays = baseMax;
    bands.forEach(function (b) {
      var min = b[keyMin];
      var max = b[keyMax];
      if (min === null && max === null) return;
      var band = { minDays: min, maxDays: max };
      if (b.tempMin !== null) band.tempMin = b.tempMin;
      if (b.tempMax !== null) band.tempMax = b.tempMax;
      out.bands.push(band);
    });
    if (out.minDays === undefined && out.maxDays === undefined && !out.bands.length) return null;
    return out;
  }

  function roundTempInput(v) {
    return Math.round(Number(v) * 10) / 10;
  }

  function tempFormValues() {
    var cMin = ruleNum($('plantTempMin'));
    var cMax = ruleNum($('plantTempMax'));
    if (cMin === null && cMax === null) { cMin = 5; cMax = 25; }
    var aLow = ruleNum($('plantTempAlarmLow'));
    var aHigh = ruleNum($('plantTempAlarmHigh'));
    var effLow = aLow === null && cMin !== null ? roundTempInput(cMin - 5) : aLow;
    var effHigh = aHigh === null && cMax !== null ? roundTempInput(cMax + 5) : aHigh;
    return { cMin: cMin, cMax: cMax, aLow: aLow, aHigh: aHigh, effLow: effLow, effHigh: effHigh };
  }

  function updatePlantTempHint() {
    var hint = $('plantTempHint');
    if (!hint) return;
    var v = tempFormValues();
    var ok = v.cMin !== null && v.cMax !== null && v.cMin < v.cMax &&
      v.effLow !== null && v.effHigh !== null && v.effLow < v.cMin && v.effHigh > v.cMax;
    if (!ok) {
      hint.textContent = '默认温度区间从低到高为 0 / 5 / 25 / 30℃（红 / 绿 / 绿 / 红）；只改绿灯舒适区间时，两侧红灯界限自动按上下各 5℃ 跟随，手动改过红灯界限后以手动值为准。高温预警按季节放宽阈值（春/秋 +2℃、夏 +0℃、冬 +4℃），最高温高于日均温 5℃ 以上按短时波动忽略。';
      return;
    }
    hint.textContent = '当前判定：<' + fmtTemp(v.effLow) + '℃ 红灯冻伤 · ' +
      fmtTemp(v.effLow) + '–' + fmtTemp(v.cMin) + '℃ 黄灯低温 · ' +
      fmtTemp(v.cMin) + '–' + fmtTemp(v.cMax) + '℃ 绿灯正常 · ' +
      fmtTemp(v.cMax) + '–' + fmtTemp(v.effHigh) + '℃ 黄灯偏热 · ≥' +
      fmtTemp(v.effHigh) + '℃ 红灯高温（高温阈值按季节自动放宽，最高温高于日均温 5℃ 以上按短时波动忽略）';
  }

  function syncPlantTempInputs() {
    var cMinEl = $('plantTempMin');
    var cMaxEl = $('plantTempMax');
    var aLowEl = $('plantTempAlarmLow');
    var aHighEl = $('plantTempAlarmHigh');
    if (!cMinEl || !cMaxEl || !aLowEl || !aHighEl) return;
    var cMin = ruleNum(cMinEl);
    var cMax = ruleNum(cMaxEl);
    if (cMin === null) cMin = 5;
    if (cMax === null) cMax = 25;
    if (aLowEl.getAttribute('data-auto') === '1') aLowEl.value = String(roundTempInput(cMin - 5));
    if (aHighEl.getAttribute('data-auto') === '1') aHighEl.value = String(roundTempInput(cMax + 5));
    updatePlantTempHint();
  }

  function openPlantModal(plant) {
    editingPlantId = plant ? plant.id : null;
    $('plantModalTitle').textContent = plant ? '编辑植物' : '添加植物';
    $('plantName').value = plant ? plant.name : '';
    $('plantSpecies').value = plant ? (plant.species || '') : '';
    fillPlantLocationSelect(plant ? (plant.locationId || '') : '');
    toggleNewLocationInput(false);
    $('plantLight').value = plant ? (ST.normalizeLight(plant.light) || '') : 'diffuse';
    $('plantLightMin').value = plant && typeof plant.lightHoursMin === 'number' ? plant.lightHoursMin : '';
    $('plantLightMax').value = plant && typeof plant.lightHoursMax === 'number' ? plant.lightHoursMax : '';
    $('plantPottedAt').value = plant ? (plant.pottedAt || '') : todayInput();
    $('plantSoilGrain').value = plant && plant.soilGrain !== null && plant.soilGrain !== undefined ? plant.soilGrain : '';
    $('plantVentilationNeed').value = plant ? (plant.ventilationNeed || '') : '';
    $('plantVentilationNote').value = plant ? (plant.ventilationNote || '') : '';
    $('plantNote').value = plant ? (plant.note || '') : '';

    // 温度舒适区间（绿灯）与红灯界限：缺省 5–25℃ / 0–30℃；
    // 红灯界限等于两侧各 5℃ 自动值时标记 data-auto=1，只改舒适区间时自动跟随
    var tc = ST.tempComfortOf(plant || {});
    $('plantTempMin').value = String(tc.min);
    $('plantTempMax').value = String(tc.max);
    $('plantTempAlarmLow').value = String(tc.alarmLow);
    $('plantTempAlarmHigh').value = String(tc.alarmHigh);
    var rawLow = plant ? ruleNum({ value: plant.tempAlarmLow }) : null;
    var rawHigh = plant ? ruleNum({ value: plant.tempAlarmHigh }) : null;
    $('plantTempAlarmLow').setAttribute('data-auto',
      (!plant || rawLow === null || Math.abs(rawLow - roundTempInput(tc.min - 5)) < 1e-9) ? '1' : '0');
    $('plantTempAlarmHigh').setAttribute('data-auto',
      (!plant || rawHigh === null || Math.abs(rawHigh - roundTempInput(tc.max + 5)) < 1e-9) ? '1' : '0');
    updatePlantTempHint();

    fillPlantRules(plant);
    state.pendingCover = null;

    var preview = $('plantCoverPreview');
    clear(preview);
    var existing = plant ? state.photoById[plant.coverPhotoId] : null;
    if (existing) {
      var img = mk('img');
      img.src = PH.urlOfPhoto(existing);
      img.alt = '封面';
      preview.appendChild(img);
      $('btnClearCover').hidden = false;
    } else {
      preview.textContent = '未选择';
      $('btnClearCover').hidden = true;
    }
    $('plantCoverFile').value = '';
    openModal('modalPlant');
    setTimeout(function () { $('plantName').focus(); }, 40);
  }

  function handleCoverPick(file) {
    if (!file) return;
    if (!DB.canPhotos()) { toast('当前模式不支持照片', 'warn'); return; }
    toast('正在压缩照片…');
    PH.compress(file).then(function (res) {
      state.pendingCover = res;
      var preview = $('plantCoverPreview');
      clear(preview);
      var img = mk('img');
      img.src = PH.urlFor('pending-cover', res.thumbBlob);
      img.alt = '封面预览';
      preview.appendChild(img);
      $('btnClearCover').hidden = false;
      toast('照片已就绪', 'ok');
    }).catch(function (err) {
      console.error('[PJ] 封面压缩失败', err);
      toast('照片处理失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  function savePlantForm(e) {
    e.preventDefault();
    var name = $('plantName').value.trim();
    if (!name) { toast('请填写植物名字', 'warn'); return; }
    var nowIso = localIso(new Date());
    var base = editingPlantId ? findPlant(editingPlantId) : null;

    var waterMin = ruleNum($('plantWaterMin'));
    var waterMax = ruleNum($('plantWaterMax'));
    var fertMin = ruleNum($('plantFertMin'));
    var fertMax = ruleNum($('plantFertMax'));
    var soilGrain = ruleNum($('plantSoilGrain'));
    if (soilGrain !== null && (soilGrain < 0 || soilGrain > 100)) {
      toast('颗粒土占比需在 0–100 之间', 'warn');
      return;
    }

    // 温度舒适区间与红灯界限
    var tcMin = ruleNum($('plantTempMin'));
    var tcMax = ruleNum($('plantTempMax'));
    if (tcMin === null && tcMax === null) { tcMin = 5; tcMax = 25; }
    else if (tcMin === null || tcMax === null) {
      toast('请同时填写温度舒适区间的下限和上限', 'warn');
      return;
    }
    if (tcMin < -20 || tcMin > 60 || tcMax < -20 || tcMax > 60) {
      toast('温度舒适区间应在 -20–60℃ 之间', 'warn');
      return;
    }
    if (tcMin >= tcMax) {
      toast('温度舒适区间下限应小于上限', 'warn');
      $('plantTempMax').focus();
      return;
    }
    var tcAlarmLow = ruleNum($('plantTempAlarmLow'));
    var tcAlarmHigh = ruleNum($('plantTempAlarmHigh'));
    if (tcAlarmLow === null) tcAlarmLow = roundTempInput(tcMin - 5);
    if (tcAlarmHigh === null) tcAlarmHigh = roundTempInput(tcMax + 5);
    if (tcAlarmLow < -30 || tcAlarmLow > 60 || tcAlarmHigh < -30 || tcAlarmHigh > 60) {
      toast('红灯警报界限应在 -30–60℃ 之间', 'warn');
      return;
    }
    if (tcAlarmLow >= tcMin) {
      toast('低温红灯界限应低于舒适区间下限', 'warn');
      $('plantTempAlarmLow').focus();
      return;
    }
    if (tcAlarmHigh <= tcMax) {
      toast('高温红灯界限应高于舒适区间上限', 'warn');
      $('plantTempAlarmHigh').focus();
      return;
    }

    var rangeErr = ruleRangeError(waterMin, waterMax, '浇水周期', 365) ||
      ruleRangeError(fertMin, fertMax, '施肥周期', 365);
    if (rangeErr) { toast(rangeErr, 'warn'); return; }

    // 光照需求：强度沿用地点环境的六档，时长是每日区间（可只填一侧）
    var lightMin = ruleNum($('plantLightMin'));
    var lightMax = ruleNum($('plantLightMax'));
    if (lightMin !== null && (lightMin < 0 || lightMin > 24)) {
      toast('每日光照最少时长需在 0–24 小时之间', 'warn');
      $('plantLightMin').focus();
      return;
    }
    if (lightMax !== null && (lightMax < 0 || lightMax > 24)) {
      toast('每日光照最多时长需在 0–24 小时之间', 'warn');
      $('plantLightMax').focus();
      return;
    }
    if (lightMin !== null && lightMax !== null && lightMin > lightMax) {
      toast('光照最少时长不能大于最多时长', 'warn');
      $('plantLightMax').focus();
      return;
    }
    var bandRes = readBands();
    if (bandRes.error) { toast(bandRes.error, 'warn'); return; }
    var waterRule = buildRule(waterMin, waterMax, bandRes.bands, 'waterMin', 'waterMax');
    var fertRule = buildRule(fertMin, fertMax, bandRes.bands, 'fertMin', 'fertMax');

    var locSel = $('plantLocationId').value;
    var newLocName = '';
    if (locSel === '__new') {
      newLocName = $('plantLocationNew').value.trim();
      if (!newLocName) { toast('请填写新地点名称', 'warn'); $('plantLocationNew').focus(); return; }
    }

    var plant = {
      id: editingPlantId || DB.uid('plant'),
      name: name.slice(0, 40),
      species: $('plantSpecies').value.trim().slice(0, 60),
      locationId: '',
      location: '',
      light: ST.normalizeLight($('plantLight').value),
      lightHoursMin: lightMin,
      lightHoursMax: lightMax,
      pottedAt: $('plantPottedAt').value || '',
      soilGrain: soilGrain,
      ventilationNeed: $('plantVentilationNeed').value,
      ventilationNote: $('plantVentilationNote').value.trim().slice(0, 100),
      tempComfortMin: tcMin,
      tempComfortMax: tcMax,
      tempAlarmLow: tcAlarmLow,
      tempAlarmHigh: tcAlarmHigh,
      coverPhotoId: base ? (base.coverPhotoId || '') : '',
      note: $('plantNote').value.trim().slice(0, 200),
      archived: base ? !!base.archived : false,
      createdAt: base ? base.createdAt : nowIso,
      updatedAt: nowIso
    };
    if (waterRule) plant.waterRule = waterRule;
    if (fertRule) plant.fertRule = fertRule;

    // 1) 先解决地点引用（可能需要就地新建）
    var chain = Promise.resolve();
    if (locSel === '__new') {
      newLocName = newLocName.slice(0, 30);
      var exist = state.locations.filter(function (l) { return l.name === newLocName; })[0];
      if (exist) {
        plant.locationId = exist.id;
        plant.location = exist.name;
      } else {
        var newLoc = {
          id: DB.uid('loc'),
          name: newLocName,
          orientation: '',
          ventilation: '',
          note: '',
          createdAt: nowIso,
          updatedAt: nowIso
        };
        chain = DB.saveLocation(newLoc).then(function () {
          plant.locationId = newLoc.id;
          plant.location = newLoc.name;
        });
      }
    } else if (locSel && state.locationById[locSel]) {
      plant.locationId = locSel;
      plant.location = state.locationById[locSel].name;
    }

    // 2) 封面照片
    chain = chain.then(function () {
      if (!state.pendingCover) return null;
      var photo = {
        id: DB.uid('photo'),
        plantId: plant.id,
        takenAt: nowIso,
        mime: state.pendingCover.mime,
        w: state.pendingCover.w,
        h: state.pendingCover.h,
        note: '封面',
        blob: state.pendingCover.blob,
        thumbBlob: state.pendingCover.thumbBlob
      };
      return DB.savePhoto(photo).then(function () {
        plant.coverPhotoId = photo.id;
        state.pendingCover = null;
      });
    });

    // 3) 保存植物
    chain.then(function () {
      return DB.savePlant(plant);
    }).then(function () {
      closeModal('modalPlant');
      var extra = locSel === '__new' ? '，并新建地点「' + plant.location + '」' : '';
      toast((editingPlantId ? '已保存修改' : '已添加「' + plant.name + '」') + extra, 'ok');
      refresh();
    }).catch(function (err) {
      console.error('[PJ] 保存植物失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  /* ================= 养护记录表单 ================= */

  var MULTI_TYPES = ['water', 'fertilize', 'repot', 'prune'];   // 可多选的动作类型
  var editingLogId = null;
  var editingLogType = null;   // 正在编辑的原始类型（用于判断单值类型改类型 vs 动作类型追加）
  var currentLogTypes = ['water'];
  var logValues = {};        // type -> 输入值（切换类型时保留已填内容）

  function fillLogPlantSelect(selected) {
    var sel = $('logPlant');
    clear(sel);
    state.plants.forEach(function (p) {
      var o = mk('option', null, p.name);
      o.value = p.id;
      sel.appendChild(o);
    });
    if (selected) sel.value = selected;
    if (!sel.value && state.plants[0]) sel.value = state.plants[0].id;
  }

  function isMultiType(type) {
    return MULTI_TYPES.indexOf(type) >= 0;
  }

  function renderLogTypeChips() {
    // 新增记录时不再提供「温度」；编辑历史温度记录时只显示它，且锁定类型
    var editingTemp = !!editingLogId && editingLogType === 'temp';
    Array.prototype.forEach.call($('logTypePicker').querySelectorAll('.type-chip'), function (b) {
      var type = b.getAttribute('data-type');
      if (type === 'temp') {
        b.hidden = !editingTemp;
        b.disabled = editingTemp;
      } else {
        b.hidden = editingTemp;
        b.disabled = false;
      }
      b.classList.toggle('is-active', currentLogTypes.indexOf(type) >= 0);
    });
  }

  function renderLogValueRows() {
    var host = $('logValueRows');
    // 重建前先收集已填内容
    Array.prototype.forEach.call(host.querySelectorAll('input[data-type]'), function (inp) {
      logValues[inp.getAttribute('data-type')] = inp.value;
    });
    clear(host);

    var rows = currentLogTypes.filter(function (t) { return !!typeMeta(t).unit; });
    if (!rows.length) {
      host.appendChild(mk('p', 'hint', '当前类型不需要填用量'));
      return;
    }

    rows.forEach(function (type) {
      var meta = typeMeta(type);
      var row = mk('div', 'value-row');
      row.appendChild(mk('span', 'vl', meta.label));

      var wrap = mk('div', 'input-unit');
      var inp = mk('input');
      inp.type = 'number';
      inp.step = '0.1';
      if (type !== 'temp') inp.min = '0';
      inp.placeholder = type === 'temp' ? '例如 24.5' : '选填';
      inp.setAttribute('data-type', type);
      inp.value = logValues[type] === undefined ? '' : logValues[type];
      inp.addEventListener('input', function () { logValues[type] = inp.value; });

      wrap.appendChild(inp);
      wrap.appendChild(mk('span', null, meta.unit));
      row.appendChild(wrap);
      host.appendChild(row);
    });
  }

  function setLogTypes(types) {
    currentLogTypes = (types && types.length) ? types.slice() : ['water'];
    renderLogTypeChips();
    renderLogValueRows();
  }

  function toggleLogType(type) {
    // 温度 / 笔记是单值类型，独占选择
    if (!isMultiType(type)) {
      var editingRec = editingLogId ? state.logs.filter(function (l) { return l.id === editingLogId; })[0] : null;
      var inGroup = editingRec ? logRowGroup(editingRec).length > 1 : false;
      if (currentLogTypes.length > 1 || inGroup) {
        toast('同一次记录包含多个动作，不能直接改成「温度 / 笔记」；请展开后分别编辑。', 'warn');
        return;
      }
      setLogTypes([type]);
      return;
    }

    // 编辑一条「温度 / 笔记」记录时，点动作类型等于改类型（单值类型不能与动作类型同组）
    if (editingLogId && editingLogType && !isMultiType(editingLogType) && currentLogTypes.length === 1) {
      setLogTypes([type]);
      return;
    }

    var picked = currentLogTypes.indexOf(type) >= 0;
    if (picked) {
      var next = currentLogTypes.filter(function (t) { return t !== type; });
      if (!next.length) { toast('至少保留一个类型', 'warn'); return; }
      setLogTypes(next);
      return;
    }

    // 加入动作类型：先剔除温度/笔记等独占类型
    var base = currentLogTypes.filter(function (t) { return isMultiType(t); });
    setLogTypes(base.concat([type]));
  }

  // 记录页折叠成同一行的一组记录：同植物 + 同 sourceId
  function logRowGroup(log) {
    if (!log) return [];
    if (!log.sourceId) return [log];
    return state.logs.filter(function (l) {
      return l.sourceId === log.sourceId && l.plantId === log.plantId;
    }).sort(function (a, b) {
      return TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type);
    });
  }

  function openLogModal(plantId, log) {
    if (!state.plants.length) {
      toast('请先添加植物', 'warn');
      openPlantModal(null);
      return;
    }
    editingLogId = log ? log.id : null;
    editingLogType = log ? log.type : null;
    var rowGroup = log ? logRowGroup(log) : [];
    $('logModalTitle').textContent = log
      ? (rowGroup.length > 1 ? '编辑记录（' + rowGroup.length + ' 项）' : '编辑记录')
      : '记一笔养护';
    var hint = $('logEditHint');
    hint.hidden = !log;
    if (log) {
      if (rowGroup.length > 1) {
        var hintNames = rowGroup.map(function (l) { return typeMeta(l.type).label; }).join('、');
        hint.textContent = '这条折叠记录包含 ' + rowGroup.length + ' 种动作（' + hintNames +
          '），已一起载入；取消勾选某个动作并保存会删除它，新勾选的动作会追加，时间与备注同步整组。';
      } else {
        hint.textContent = '编辑时再勾选其它养护动作，保存后会追加为同一次记录，不会覆盖原有类型。';
      }
      // 历史温度记录只改时间 / 数值 / 备注，不提示追加其它动作
      if (editingLogType === 'temp') hint.hidden = true;
    }

    var preferPlant = plantId || (log ? log.plantId : '') || state.currentPlantId ||
      (state.filters.logPlant !== 'all' ? state.filters.logPlant : '');
    fillLogPlantSelect(preferPlant);
    $('logAt').value = log ? toLocalInput(log.at) : toLocalInput(new Date());
    $('logNote').value = log ? (log.note || '') : '';

    // 先清掉上一次表单残留的输入行，避免它们覆盖本次要回填的值
    clear($('logValueRows'));
    logValues = {};
    if (log) {
      // 折叠记录：把同一次提交的全部动作一起载入表单
      var loadList = rowGroup.length ? rowGroup : [log];
      loadList.forEach(function (l) {
        logValues[l.type] = (l.value === null || l.value === undefined) ? '' : String(l.value);
      });
      setLogTypes(loadList.map(function (l) { return l.type; }));
    } else {
      setLogTypes(['water']);
    }

    state.pendingLogPhoto = null;
    var preview = $('logPhotoPreview');
    clear(preview);
    var photoLog = rowGroup.filter(function (l) { return !!l.photoId; })[0] || log;
    var existing = photoLog && photoLog.photoId ? state.photoById[photoLog.photoId] : null;
    if (existing) {
      var img = mk('img');
      img.src = PH.urlOfPhoto(existing);
      img.alt = '记录照片';
      preview.appendChild(img);
    } else {
      preview.textContent = '未选择';
    }
    $('logPhotoFile').value = '';
    openModal('modalLog');
  }

  function handleLogPhotoPick(file) {
    if (!file) return;
    if (!DB.canPhotos()) { toast('当前模式不支持照片', 'warn'); return; }
    toast('正在压缩照片…');
    PH.compress(file).then(function (res) {
      state.pendingLogPhoto = res;
      var preview = $('logPhotoPreview');
      clear(preview);
      var img = mk('img');
      img.src = PH.urlFor('pending-log', res.thumbBlob);
      img.alt = '记录照片预览';
      preview.appendChild(img);
      toast('照片已就绪', 'ok');
    }).catch(function (err) {
      console.error('[PJ] 记录照片压缩失败', err);
      toast('照片处理失败', 'error');
    });
  }

  function saveLogForm(e) {
    e.preventDefault();
    var plantId = $('logPlant').value;
    if (!plantId) { toast('请选择植物', 'warn'); return; }
    var at = $('logAt').value;
    if (!at) { toast('请选择时间', 'warn'); return; }
    if (!currentLogTypes.length) { toast('请至少选择一个类型', 'warn'); return; }

    // 收集用量输入
    Array.prototype.forEach.call($('logValueRows').querySelectorAll('input[data-type]'), function (inp) {
      logValues[inp.getAttribute('data-type')] = inp.value;
    });

    var stamp = localIso(new Date());
    var atFull = at.length === 16 ? at + ':00' : at;
    var note = $('logNote').value.trim().slice(0, 200);
    var old = editingLogId ? state.logs.filter(function (l) { return l.id === editingLogId; })[0] : null;
    var isEditing = !!editingLogId;

    // 折叠记录：同植物 + 同 sourceId 的多条一起编辑；单条编辑保留原有追加逻辑
    var picked = currentLogTypes.slice();
    var rowGroup = (isEditing && old) ? logRowGroup(old) : [];
    var groupEditing = rowGroup.length > 1;
    var groupByType = {};
    if (groupEditing) {
      rowGroup.forEach(function (l) { groupByType[l.type] = l; });
    }

    // 组内原有、这次取消勾选的类型 —— 保存后删除对应记录（只删本组自身，不动引用来源）
    var removedLogs = groupEditing ? rowGroup.filter(function (l) {
      return picked.indexOf(l.type) < 0;
    }) : [];
    var removedIds = {};
    removedLogs.forEach(function (l) { removedIds[l.id] = true; });

    var appended = [];
    var skippedDup = 0;
    var types;
    var sourceId;

    if (groupEditing) {
      types = picked.slice();
      // 只剩一个动作就不再是「一组」：清掉 sourceId，列表自动变回普通单条
      sourceId = picked.length > 1 ? (old.sourceId || DB.uid('batch')) : '';
    } else {
      appended = isEditing ? picked.slice(1) : [];
      if (isEditing && old && old.sourceId) {
        var inGroup = {};
        state.logs.forEach(function (l) {
          if (l.sourceId === old.sourceId && l.id !== old.id) inGroup[l.type] = true;
        });
        var beforeCount = appended.length;
        appended = appended.filter(function (t) { return !inGroup[t]; });
        skippedDup = beforeCount - appended.length;
      }
      types = isEditing ? [picked[0]].concat(appended) : picked;
      // 只剩一条时不带 sourceId，避免出现「角标 1」的伪分组；
      // 但地点测温这类「单条本来就有 sourceId」的扇出记录要保留来源，否则无法整组删除
      var keepFanoutSource = isEditing && old && old.sourceId && rowGroup.length === 1;
      sourceId = keepFanoutSource ? old.sourceId
        : (types.length > 1 ? ((old && old.sourceId) || DB.uid('batch')) : '');
    }

    var entries = types.map(function (type, idx) {
      var meta = typeMeta(type);
      var raw = logValues[type];
      var value = (raw === '' || raw === undefined || raw === null || !meta.unit) ? null : parseFloat(raw);
      if (value !== null && isNaN(value)) value = null;
      var exist = groupEditing ? (groupByType[type] || null) : ((isEditing && idx === 0 && old) ? old : null);
      var id;
      if (!groupEditing && isEditing && idx === 0 && editingLogId) id = editingLogId;
      else if (exist) id = exist.id;
      else id = DB.uid('log');
      return {
        id: id,
        plantId: plantId,
        type: type,
        at: atFull,
        value: value,
        note: note,
        photoId: exist ? (exist.photoId || '') : '',
        sourceId: sourceId,
        locationId: exist ? (exist.locationId || '') : '',
        refPlantId: exist ? (exist.refPlantId || '') : '',
        refPlantName: exist ? (exist.refPlantName || '') : '',
        createdAt: exist ? exist.createdAt : stamp
      };
    });

    // 同一次记录的其它条目：时间与备注一起同步，类型 / 用量 / 照片 / 地点保持原值
    // 本次要删除的条目不参与同步，否则会「删了又写回」
    var siblingUpdates = [];
    if (isEditing && old && old.sourceId) {
      var entryIds = {};
      entries.forEach(function (e) { entryIds[e.id] = true; });
      state.logs.forEach(function (l) {
        if (l.sourceId !== old.sourceId) return;
        if (entryIds[l.id] || removedIds[l.id]) return;
        var copy = {};
        for (var k in l) {
          if (Object.prototype.hasOwnProperty.call(l, k)) copy[k] = l[k];
        }
        copy.at = atFull;
        copy.note = note;
        siblingUpdates.push(copy);
      });
    }

    var first = entries[0];

    // 被删记录如果带着照片，把引用转给保留的第一条，日志缩略图不会消失
    if (groupEditing && removedLogs.length) {
      var carriedPhoto = '';
      rowGroup.forEach(function (l) { if (!carriedPhoto && l.photoId) carriedPhoto = l.photoId; });
      if (carriedPhoto && !first.photoId) first.photoId = carriedPhoto;
    }

    var doSave = function () {
      var chain = Promise.resolve();

      if (state.pendingLogPhoto) {
        var photo = {
          id: DB.uid('photo'),
          plantId: plantId,
          takenAt: first.at,
          mime: state.pendingLogPhoto.mime,
          w: state.pendingLogPhoto.w,
          h: state.pendingLogPhoto.h,
          note: typeMeta(first.type).label,
          blob: state.pendingLogPhoto.blob,
          thumbBlob: state.pendingLogPhoto.thumbBlob
        };
        chain = DB.savePhoto(photo).then(function () {
          first.photoId = photo.id;
          state.pendingLogPhoto = null;
        });
      } else if (old && !groupEditing) {
        first.photoId = old.photoId || '';
      }

      chain.then(function () {
        return DB.saveLogs(entries.concat(siblingUpdates));
      }).then(function () {
        // 先写后删：即便删除失败，已有记录也不会丢
        if (!removedLogs.length) return null;
        return Promise.all(removedLogs.map(function (l) {
          return DB.deleteLog(l.id, true);
        }));
      }).then(function () {
        var plant = findPlant(plantId);
        if (plant && !plant.coverPhotoId && first.photoId) {
          plant.coverPhotoId = first.photoId;
          plant.updatedAt = stamp;
          return DB.savePlant(plant);
        }
        return null;
      }).then(function () {
        closeModal('modalLog');
        var labels = entries.map(function (l) { return typeMeta(l.type).label; }).join(' + ');
        var removedNames = removedLogs.map(function (l) { return typeMeta(l.type).label; }).join('、');
        var msg;
        if (isEditing) {
          if (groupEditing) {
            msg = '已更新这次记录（' + labels + '）';
            if (removedLogs.length) msg += '；已删除 ' + removedNames;
            if (entries.length === 1) msg += '（已变回单条记录）';
            else if (siblingUpdates.length) {
              msg += '；已同步同一次记录的时间与备注（共 ' +
                (entries.length + siblingUpdates.length) + ' 条）';
            }
          } else {
            msg = appended.length
              ? '已更新记录，并追加 ' + appended.length + ' 条（' + labels + '）'
              : '记录已更新';
            if (skippedDup) msg += '；' + skippedDup + ' 个类型已在这次记录里，未重复添加';
            if (siblingUpdates.length) {
              msg += '；已同步同一次记录的时间与备注（共 ' + (siblingUpdates.length + 1) + ' 条）';
            }
          }
        } else {
          msg = '已记录：' + labels;
        }
        toast(msg, 'ok');
        refresh();
      }).catch(function (err) {
        console.error('[PJ] 保存记录失败', err);
        toast('保存失败：' + (err && err.message ? err.message : err), 'error');
      });
    };

    // 取消勾选 = 删除对应记录，保存前先确认
    if (removedLogs.length) {
      var names = removedLogs.map(function (l) {
        return typeMeta(l.type).label + '（' + ST.fmtDateTime(l.at) + '）';
      }).join('、');
      confirmDialog(
        '保存并删除',
        '这次记录里将删除：' + names + '。同组其它动作会保留，并同步为表单里的时间与备注。',
        doSave,
        '保存并删除'
      );
      return;
    }

    doSave();
  }

  /* ================= 引用复制养护记录 ================= */

  var refModalState = { targetPlantId: '', types: ['water', 'fertilize'] };

  function syncRefTypeChips() {
    Array.prototype.forEach.call($('refTypePicker').querySelectorAll('.type-chip'), function (b) {
      b.classList.toggle('is-active', refModalState.types.indexOf(b.getAttribute('data-type')) >= 0);
    });
  }

  function fillRefSourceOptions() {
    var sel = $('refSourcePlant');
    clear(sel);
    var target = findPlant(refModalState.targetPlantId);
    var candidates = target && target.locationId
      ? plantsInLocation(target.locationId).filter(function (p) {
        return p.id !== target.id && !p.archived;
      })
      : [];
    candidates.forEach(function (p) {
      var o = mk('option', null, p.name);
      o.value = p.id;
      sel.appendChild(o);
    });
    return candidates;
  }

  function computeRefPreview() {
    var targetId = refModalState.targetPlantId;
    var sourceId = $('refSourcePlant').value;
    var bounds = rangeBounds($('refRange').value);
    var types = refModalState.types;

    var existing = {};
    state.logs.forEach(function (l) {
      if (l.plantId === targetId) existing[ST.dayKey(l.at) + '|' + l.type] = true;
    });

    var matched = 0;
    var addable = 0;
    var skipped = 0;
    var seen = {};
    var items = [];

    if (sourceId && types.length) {
      state.logs.forEach(function (l) {
        if (l.plantId !== sourceId || types.indexOf(l.type) < 0) return;
        var day = ST.dayKey(l.at);
        if (bounds.from && day < bounds.from) return;
        if (bounds.to && day > bounds.to) return;
        matched += 1;
        var key = day + '|' + l.type;
        if (seen[key] || existing[key]) { skipped += 1; return; }
        seen[key] = true;
        addable += 1;
        items.push({ source: l });
      });
    }

    $('refPreview').textContent = '匹配 ' + matched + ' 条 · 可新增 ' + addable + ' 条 · 跳过 ' + skipped + ' 条';
    $('btnRefMerge').textContent = '合并 ' + addable + ' 条';
    $('btnRefMerge').disabled = !addable;
    return items;
  }

  function openRefLogsModal(plantId) {
    var target = findPlant(plantId || state.currentPlantId);
    if (!target) { toast('请先选择植物', 'warn'); return; }
    refModalState.targetPlantId = target.id;
    refModalState.types = ['water', 'fertilize'];

    var candidates = fillRefSourceOptions();
    if (!candidates.length) {
      toast(target.locationId ? '同地点没有其它在养植物可引用' : '这株植物还没有分配地点', 'warn');
      return;
    }

    $('refSourcePlant').value = candidates[0].id;
    $('refRange').value = '30';
    syncRefTypeChips();
    $('refLogsHint').textContent = '把同地点其它植物的记录合并到「' + target.name + '」，已有记录不会被覆盖。';
    computeRefPreview();
    openModal('modalRefLogs');
  }

  function saveRefLogs(e) {
    e.preventDefault();
    var target = findPlant(refModalState.targetPlantId);
    if (!target) { toast('目标植物不存在', 'warn'); return; }
    var source = findPlant($('refSourcePlant').value);
    if (!source) { toast('请选择来源植物', 'warn'); return; }

    var entries = computeRefPreview();
    if (!entries.length) { toast('没有需要新增的记录', 'warn'); return; }

    var stamp = localIso(new Date());
    var items = entries.map(function (entry) {
      var l = entry.source;
      return {
        id: DB.uid('log'),
        plantId: target.id,
        locationId: target.locationId || '',
        type: l.type,
        at: l.at,
        value: l.value,
        note: l.note || '',
        photoId: '',
        sourceId: '',
        refPlantId: source.id,
        refPlantName: source.name,
        createdAt: stamp
      };
    });

    var btn = $('btnRefMerge');
    btn.disabled = true;
    DB.saveLogs(items).then(function () {
      closeModal('modalRefLogs');
      toast('已从「' + source.name + '」合并 ' + items.length + ' 条记录', 'ok');
      refresh();
    }).catch(function (err) {
      console.error('[PJ] 引用复制失败', err);
      toast('保存失败：' + (err && err.message ? err.message : err), 'error');
      btn.disabled = false;
    });
  }

  /* ================= 照片表单 ================= */

  var photoShareIds = [];                        // 上传时「同时用于」的植物 id
  var photoLinkState = { photoId: '', ids: [] };  // 灯箱里关联已有照片

  /* 植物多选胶囊：selectedIds 就地增删，fixedId 固定勾选且不可点 */
  function renderPlantPicks(hostId, selectedIds, fixedId) {
    var host = $(hostId);
    if (!host) return;
    clear(host);
    var list = state.plants.filter(function (p) { return !p.archived; });
    if (!list.length) {
      host.appendChild(mk('p', 'hint', '还没有可选的植物'));
      return;
    }
    list.forEach(function (p) {
      var on = p.id === fixedId || selectedIds.indexOf(p.id) >= 0;
      var b = mk('button', 'plant-pick' + (on ? ' is-on' : ''), p.name);
      b.type = 'button';
      if (p.id === fixedId) {
        b.disabled = true;
        b.title = '当前植物，已固定包含';
      } else {
        b.addEventListener('click', function () {
          var i = selectedIds.indexOf(p.id);
          if (i >= 0) selectedIds.splice(i, 1);
          else selectedIds.push(p.id);
          b.classList.toggle('is-on', selectedIds.indexOf(p.id) >= 0);
        });
      }
      host.appendChild(b);
    });
  }

  function openPhotoModal(plantId) {
    if (!DB.canPhotos()) { toast('当前模式不支持照片', 'warn'); return; }
    state.currentPlantId = plantId || state.currentPlantId;
    $('photoAt').value = todayInput();
    $('photoNote').value = '';
    $('photoFiles').value = '';
    photoShareIds = [];
    renderPlantPicks('photoSharePlants', photoShareIds, state.currentPlantId);
    openModal('modalPhoto');
  }

  function openPhotoLinkModal() {
    var lb = state.lightbox;
    var cur = lb && lb.list[lb.index];
    if (!cur) return;
    var ids = photoPlantIds(cur);
    photoLinkState = { photoId: cur.id, ids: ids.slice() };
    renderPlantPicks('photoLinkPlants', photoLinkState.ids, '');
    $('photoLinkHint').textContent = '这张照片现在用在：' + ids.map(function (id) {
      return plantName(id);
    }).join('、') + '。再勾选其它植物即可共用，文件仍只存一份。';
    openModal('modalPhotoLink');
  }

  function savePhotoLink(e) {
    e.preventDefault();
    var ids = photoLinkState.ids.slice();
    if (!ids.length) { toast('请至少勾选一株植物', 'warn'); return; }
    DB.linkPhotoToPlants(photoLinkState.photoId, ids).then(function (added) {
      closeModal('modalPhotoLink');
      if (!added) {
        toast('这些植物已经关联过这张照片', 'warn');
        return null;
      }
      toast('已关联到 ' + added + ' 株植物', 'ok');
      return refresh().then(function () {
        // 刷新后 state.photos 是新对象，灯箱列表要换成新引用
        var lb = state.lightbox;
        if (!lb) return null;
        lb.list = lb.list.map(function (p) { return state.photoById[p.id] || p; });
        renderLightbox();
        return null;
      });
    }).catch(function (err) {
      console.error('[PJ] 关联照片失败', err);
      toast('关联失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  function savePhotoForm(e) {
    e.preventDefault();
    var plantId = state.currentPlantId;
    if (!plantId) { toast('请先选择植物', 'warn'); return; }
    var files = Array.prototype.slice.call($('photoFiles').files || []);
    if (!files.length) { toast('请选择照片', 'warn'); return; }

    var dateStr = $('photoAt').value || todayInput();
    var note = $('photoNote').value.trim().slice(0, 60);

    // 默认取系统时间：选今天就用当前时分秒，选别的日期则保留当前时刻
    var now = new Date();
    var baseDate = dateStr === todayInput()
      ? now
      : new Date(dateStr + 'T' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()));
    // 当前植物固定包含，另加勾选的「同时用于」
    var shareIds = [plantId].concat(photoShareIds.filter(function (id) { return id !== plantId; }));
    var btnSave = $('formPhoto').querySelector('button[type="submit"]');
    btnSave.disabled = true;
    toast('正在处理 ' + files.length + ' 张照片…');

    var chain = Promise.resolve();
    var saved = [];

    files.forEach(function (file) {
      chain = chain.then(function () {
        return PH.compress(file).then(function (res) {
          var photo = {
            id: DB.uid('photo'),
            plantId: plantId,
            plantIds: shareIds,
            // 同一批多张照片依次往后错开 1 秒，保证时间线顺序稳定
            takenAt: isoSeconds(new Date(baseDate.getTime() + saved.length * 1000)),
            mime: res.mime,
            w: res.w,
            h: res.h,
            note: note,
            blob: res.blob,
            thumbBlob: res.thumbBlob
          };
          return DB.savePhoto(photo).then(function () { saved.push(photo); });
        });
      });
    });

    chain.then(function () {
      var plant = findPlant(plantId);
      if (plant && !plant.coverPhotoId && saved[0]) {
        plant.coverPhotoId = saved[0].id;
        plant.updatedAt = localIso(new Date());
        return DB.savePlant(plant);
      }
      return null;
    }).then(function () {
      closeModal('modalPhoto');
      toast('已保存 ' + saved.length + ' 张照片', 'ok');
      refresh();
    }).catch(function (err) {
      console.error('[PJ] 照片保存失败', err);
      toast('照片保存失败：' + (err && err.message ? err.message : err), 'error');
    }).then(function () {
      btnSave.disabled = false;
    });
  }

  /* ================= 图片查看 ================= */

  function openLightbox(list, index, viewPlantId) {
    if (!list || !list.length) return;
    var i = Math.max(0, Math.min(index, list.length - 1));
    state.lightbox = {
      list: list,
      index: i,
      compare: false,
      viewPlantId: viewPlantId || (list[i] && list[i].plantId) || '',
      angles: {},  // 每张照片的查看角度（只影响显示，不改文件）
      zooms: {}    // 每张照片的缩放与平移，同样只影响查看
    };
    $('lightboxCompare').hidden = true;
    $('btnLightboxCompare').textContent = '对比首张';
    renderLightbox();
    openModal('modalLightbox');
  }

  function renderLightbox() {
    var lb = state.lightbox;
    var cur = lb.list[lb.index];
    if (!cur) return;
    $('lightboxImg').src = PH.urlOfFull(cur);
    $('lightboxImg').style.opacity = '1';
    $('lightboxTitle').textContent = cur.note || '生长照片';
    $('lightboxDate').textContent = ST.fmtDateTime(cur.takenAt) + ' · 第 ' + (lb.index + 1) + '/' + lb.list.length + ' 张';
    $('lightboxPrev').style.visibility = lb.list.length > 1 ? 'visible' : 'hidden';
    $('lightboxNext').style.visibility = lb.list.length > 1 ? 'visible' : 'hidden';
    $('btnLightboxCompare').style.display = lb.list.length > 1 ? '' : 'none';

    // 共享照片可能属于多株：以「当前正在看的那株」为操作对象
    var plantId = (cur.plantIds && cur.plantIds.indexOf(lb.viewPlantId) >= 0)
      ? lb.viewPlantId
      : cur.plantId;
    var plant = findPlant(plantId);
    var coverBtn = $('btnLightboxCover');
    if (coverBtn) {
      if (!plant) {
        coverBtn.hidden = true;
      } else {
        coverBtn.hidden = false;
        var isCover = plant.coverPhotoId === cur.id;
        coverBtn.textContent = isCover ? '当前封面' : '设为封面';
        coverBtn.disabled = isCover;
      }
    }

    var ids = photoPlantIds(cur);
    var refsEl = $('lightboxRefs');
    if (refsEl) {
      if (ids.length > 1) {
        refsEl.textContent = '共 ' + ids.length + ' 株在用：' +
          ids.map(function (id) { return plantName(id); }).join('、');
      } else {
        refsEl.textContent = '';
      }
    }

    if (lb.compare) {
      $('lightboxCompareImg').src = PH.urlOfFull(lb.list[0]);
    }

    applyLightboxRotation();
  }

  /* ---------------- 图片旋转查看 ---------------- */

  function lightboxAngle() {
    var lb = state.lightbox;
    if (!lb || !lb.list || !lb.list[lb.index]) return 0;
    var id = lb.list[lb.index].id;
    return (lb.angles && lb.angles[id]) || 0;
  }

  function applyLightboxRotation() {
    var lb = state.lightbox;
    var img = $('lightboxImg');
    if (!img) return;
    var angle = lightboxAngle();

    var deg = $('lightboxRotDeg');
    if (deg) deg.textContent = angle + '°';
    var reset = $('btnLightboxRotateReset');
    if (reset) reset.disabled = angle === 0;

    // 先清掉上一次的限制，回到「按可用高度自适应」的默认状态
    img.style.transform = '';
    img.style.maxWidth = '';
    img.style.maxHeight = '';
    img.style.height = '';

    if (angle % 180 !== 0) {
      // 转 90°/270°：视觉宽高互换，用一个正方形框保证旋转后仍完整可见
      var stage = document.querySelector('.lightbox-stage');
      var maxH = parseFloat(global.getComputedStyle(img).maxHeight);
      if (!isFinite(maxH) || maxH <= 0) {
        maxH = Math.round(global.innerHeight * (global.innerWidth <= 720 ? 0.48 : 0.62));
      }
      var availW = stage ? (stage.clientWidth - 8) : maxH;
      var side = Math.max(160, Math.round(Math.min(maxH, availW)));
      img.style.height = side + 'px';
      img.style.maxWidth = side + 'px';
      img.style.maxHeight = side + 'px';
    }

    applyLightboxTransform();
  }

  function rotateLightbox(delta) {
    var lb = state.lightbox;
    if (!lb || !lb.list || !lb.list[lb.index]) return;
    var id = lb.list[lb.index].id;
    lb.angles = lb.angles || {};
    var next = (((lb.angles[id] || 0) + delta) % 360 + 360) % 360;
    lb.angles[id] = next;
    applyLightboxRotation();
  }

  /* ---------------- 图片缩放与拖动查看 ---------------- */

  function lightboxZoom() {
    var lb = state.lightbox;
    if (!lb || !lb.list || !lb.list[lb.index]) return { scale: 1, x: 0, y: 0 };
    var z = lb.zooms && lb.zooms[lb.list[lb.index].id];
    return z ? { scale: z.scale, x: z.x, y: z.y } : { scale: 1, x: 0, y: 0 };
  }

  function saveLightboxZoom(z) {
    var lb = state.lightbox;
    if (!lb || !lb.list || !lb.list[lb.index]) return;
    lb.zooms = lb.zooms || {};
    lb.zooms[lb.list[lb.index].id] = z;
  }

  function clampLightboxPan(z) {
    var img = $('lightboxImg');
    var stage = document.querySelector('.lightbox-stage');
    if (!img || !stage || z.scale <= 1) return { scale: z.scale, x: 0, y: 0 };
    var overX = Math.max(0, (img.offsetWidth * z.scale - stage.clientWidth) / 2 + 12);
    var overY = Math.max(0, (img.offsetHeight * z.scale - stage.clientHeight) / 2 + 12);
    return {
      scale: z.scale,
      x: Math.max(-overX, Math.min(overX, z.x)),
      y: Math.max(-overY, Math.min(overY, z.y))
    };
  }

  function applyLightboxTransform() {
    var img = $('lightboxImg');
    if (!img) return;
    var z = clampLightboxPan(lightboxZoom());
    var angle = lightboxAngle();
    if (z.scale !== 1) saveLightboxZoom(z);

    var parts = [];
    if (z.x || z.y) parts.push('translate(' + Math.round(z.x) + 'px,' + Math.round(z.y) + 'px)');
    if (angle) parts.push('rotate(' + angle + 'deg)');
    if (z.scale !== 1) parts.push('scale(' + z.scale + ')');
    img.style.transform = parts.join(' ');

    var pct = $('lightboxZoomPct');
    if (pct) pct.textContent = Math.round(z.scale * 100) + '%';
    var zin = $('btnLightboxZoomIn');
    var zout = $('btnLightboxZoomOut');
    var fit = $('btnLightboxZoomFit');
    if (zin) zin.disabled = z.scale >= 4;
    if (zout) zout.disabled = z.scale <= 0.5;
    if (fit) fit.disabled = z.scale === 1;
    img.classList.toggle('is-zoomed', z.scale > 1);
  }

  function zoomLightbox(delta) {
    var z = lightboxZoom();
    var scale = Math.max(0.5, Math.min(4, Math.round((z.scale + delta) * 100) / 100));
    if (scale === 1) { z.x = 0; z.y = 0; }
    saveLightboxZoom({ scale: scale, x: z.x, y: z.y });
    applyLightboxTransform();
  }

  function fitLightbox() {
    saveLightboxZoom({ scale: 1, x: 0, y: 0 });
    applyLightboxTransform();
  }

  function setLightboxCover() {
    var lb = state.lightbox;
    var cur = lb.list[lb.index];
    if (!cur) return;
    var ownerId = (cur.plantIds && cur.plantIds.indexOf(lb.viewPlantId) >= 0) ? lb.viewPlantId : cur.plantId;
    var plant = findPlant(ownerId);
    if (!plant) { toast('植物不存在', 'warn'); return; }
    if (plant.coverPhotoId === cur.id) { toast('这张已经是封面', 'warn'); return; }

    var oldCover = plant.coverPhotoId || '';
    var oldUpdatedAt = plant.updatedAt;
    plant.coverPhotoId = cur.id;
    plant.updatedAt = localIso(new Date());

    DB.savePlant(plant).then(function () {
      toast('已设为封面', 'ok');
      renderLightbox();
      refresh();
    }).catch(function (err) {
      plant.coverPhotoId = oldCover;
      plant.updatedAt = oldUpdatedAt;
      console.error('[PJ] 设置封面失败', err);
      toast('设置封面失败', 'error');
    });
  }

  function stepLightbox(delta) {
    var lb = state.lightbox;
    if (lb.list.length < 2) return;
    lb.index = (lb.index + delta + lb.list.length) % lb.list.length;
    renderLightbox();
  }

  /* ================= 事件绑定 ================= */

  function resetPlantFilters() {
    state.filters.search = '';
    state.filters.plant = 'all';
    state.filters.location = 'all';
    var sort = sortPrefs.plant;
    if (PLANT_SORT_MODES.indexOf(sort) < 0) sort = 'name';
    state.filters.plantSort = sort;

    if ($('plantSearch')) $('plantSearch').value = '';
    if ($('plantFilter')) $('plantFilter').value = 'all';
    if ($('plantLocationFilter')) $('plantLocationFilter').value = 'all';
    if ($('plantSort')) $('plantSort').value = sort;
  }

  function resetLogFilters() {
    state.filters.logPlant = 'all';
    state.filters.logType = 'all';
    state.filters.logRange = 'all';
    state.filters.logLocation = 'all';
    if ($('logPlantFilter')) $('logPlantFilter').value = 'all';
    if ($('logTypeFilter')) $('logTypeFilter').value = 'all';
    if ($('logRangeFilter')) $('logRangeFilter').value = 'all';
    if ($('logLocationFilter')) $('logLocationFilter').value = 'all';
  }

  function goLogView(type, range, plantId) {
    resetLogFilters();
    if (type && type !== 'all') {
      state.filters.logType = type;
      if ($('logTypeFilter')) $('logTypeFilter').value = type;
    }
    if (range && range !== 'all') {
      state.filters.logRange = range;
      if ($('logRangeFilter')) $('logRangeFilter').value = range;
    }
    if (plantId && plantId !== 'all') {
      state.filters.logPlant = plantId;
      if ($('logPlantFilter')) $('logPlantFilter').value = plantId;
    }
    setView('records');
  }

  function resetAnalysisFilters() {
    state.analysisPlant = 'all';
    if ($('analysisPlant')) $('analysisPlant').value = 'all';

    var defLoc = state.locations.filter(function (l) { return l.isDefault; })[0];
    if (defLoc) {
      state.envLocation = defLoc.id;
      if ($('envLocation')) $('envLocation').value = defLoc.id;
    }
  }

  function bindEvents() {
    Array.prototype.forEach.call(document.querySelectorAll('.nav-item, .tab-item'), function (b) {
      b.addEventListener('click', function () {
        var view = b.getAttribute('data-view');
        // 已经在当前页时只滚回顶部：不重置筛选、不重建图表
        // 植物详情的导航高亮是 plants，但 state.view 是 plant，需要排除
        if (view === state.view && view !== 'plant') {
          window.scrollTo({ top: 0, behavior: 'smooth' });
          return;
        }
        if (view === 'plants') resetPlantFilters();
        if (view === 'analysis') resetAnalysisFilters();
        setView(view);
      });
    });

    $('btnQuickLog').addEventListener('click', function () { openLogModal(null, null); });
    $('fabQuickLog').addEventListener('click', function () { openLogModal(null, null); });
    $('btnAddPlant').addEventListener('click', function () { openPlantModal(null); });
    $('btnAddPlantEmpty').addEventListener('click', function () { openPlantModal(null); });
    $('btnSampleEmpty').addEventListener('click', doLoadSample);
    $('btnAddLog').addEventListener('click', function () { openLogModal(null, null); });
    $('btnGoAnalysis').addEventListener('click', function () { setView('analysis'); });
    var goTempBtn = $('btnOverviewGoTemp');
    if (goTempBtn) {
      goTempBtn.addEventListener('click', function () {
        resetPlantFilters();
        setView('plants');
      });
    }
    $('btnGoLocations').addEventListener('click', function () { setView('locations'); });
    $('btnOverviewGoPlants').addEventListener('click', function () {
      resetPlantFilters();
      setView('plants');
    });
    $('btnOverviewGoRecords').addEventListener('click', function () {
      resetLogFilters();
      setView('records');
    });

    // 地点页
    $('btnAddLocation').addEventListener('click', function () { openLocationModal(null); });
    $('btnAddLocationEmpty').addEventListener('click', function () { openLocationModal(null); });
    $('btnLocationSample').addEventListener('click', doLoadSample);
    $('locationSearch').addEventListener('input', function (e) {
      state.filters.locSearch = e.target.value;
      renderLocations();
    });
    var locationSortSel = $('locationSort');
    if (locationSortSel) {
      locationSortSel.addEventListener('change', function (e) {
        state.filters.locSort = e.target.value;
        renderLocations();
      });
    }
    var locationSortDefaultBtn = $('locationSortDefault');
    if (locationSortDefaultBtn) {
      locationSortDefaultBtn.addEventListener('click', function () { saveSortDefault('location'); });
    }
    $('formLocation').addEventListener('submit', saveLocationForm);
    $('formCity').addEventListener('submit', saveCityForm);
    $('formCityWeather').addEventListener('submit', saveCityWeatherForm);
    $('weatherCity').addEventListener('change', fillCityWeatherForm);
    $('weatherDay').addEventListener('change', fillCityWeatherForm);
    ['weatherHigh', 'weatherLow', 'weatherText'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('input', function () { syncTempWatermark(el); });
    });
    $('btnDownloadCityWeatherTemplate').addEventListener('click', downloadCityWeatherTemplate);
    $('btnPreviewCityWeather').addEventListener('click', previewCityWeatherImport);
    $('btnConfirmCityWeather').addEventListener('click', confirmCityWeatherImport);
    $('formLocTemp').addEventListener('submit', saveLocTempForm);

    // 每日环境
    $('formEnv').addEventListener('submit', saveEnvForm);
    $('btnEnvAdd').addEventListener('click', function () { openEnvModal(state.envLocation); });
    $('btnAddSunSeg').addEventListener('click', function () {
      addSegmentRow('envSunRows', '09:00', '15:00', true, getActiveLevel());
      markEnvDirty('sun');
    });
    $('btnAddGrowSeg').addEventListener('click', function () { addSegmentRow('envGrowRows', '18:00', '22:00', false); markEnvDirty('grow'); });
    $('btnEnvReuseLast').addEventListener('click', reuseLastEnv);
    $('btnEnvErase').addEventListener('click', eraseEnvRecords);
    Array.prototype.forEach.call($('envTabSwitch').querySelectorAll('.seg-btn'), function (b) {
      b.addEventListener('click', function () { setEnvTab(b.getAttribute('data-tab')); });
    });
    Array.prototype.forEach.call($('envModeSwitch').querySelectorAll('.seg-btn'), function (b) {
      b.addEventListener('click', function () { setEnvMode(b.getAttribute('data-mode')); });
    });
    $('envDate').addEventListener('change', function () { fillEnvFields($('envDate').value, true); });
    ['envTempHigh', 'envTempLow'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      bindTempStepWatermark(el);
      el.addEventListener('input', function () { syncTempWatermark(el); markEnvDirty('temp'); });
    });
    $('envSunRows').addEventListener('input', function () { markEnvDirty('sun'); });
    $('envSunRows').addEventListener('click', function () { markEnvDirty('sun'); });
    $('envSunRows').addEventListener('change', function () { markEnvDirty('sun'); });
    $('envGrowRows').addEventListener('input', function () { markEnvDirty('grow'); });
    $('envGrowRows').addEventListener('click', function () { markEnvDirty('grow'); });
    $('envGrowRows').addEventListener('change', function () { markEnvDirty('grow'); });
    $('envLevelPicker').addEventListener('click', function () { markEnvDirty('sun'); });
    $('envDateFrom').addEventListener('change', function () {
      if (envModalState.tab === 'temp') buildEnvDayRows();
      updateEnvCityRef();
    });
    $('envDateTo').addEventListener('change', function () {
      if (envModalState.tab === 'temp') buildEnvDayRows();
      updateEnvCityRef();
    });
    $('envLocation').addEventListener('change', function (e) {
      state.envLocation = e.target.value;
      renderEnvPanel();
    });
    $('envCityOverlay').addEventListener('change', function (e) {
      state.envCityOverlay = !!e.target.checked;
      renderEnvPanel();
      if (!$('modalLocationEnv').hidden) renderLocationEnvCharts();
    });
    $('locEnvCityOverlay').addEventListener('change', function (e) {
      state.envCityOverlay = !!e.target.checked;
      if (!$('modalLocationEnv').hidden) renderLocationEnvCharts();
      if (state.view === 'analysis') renderEnvPanel();
    });
    $('envRange').addEventListener('change', function (e) {
      state.envRange = e.target.value;
      renderEnvPanel();
      renderIntervalChart();
      // 趋势弹窗若开着（例如从地点卡片打开后叠加），同步范围
      if (!$('modalLocationEnv').hidden) {
        locEnvModalState.range = state.envRange;
        $('locEnvRange').value = state.envRange;
        renderLocationEnvCharts();
      }
    });
    $('locEnvRange').addEventListener('change', function (e) {
      state.envRange = e.target.value;
      locEnvModalState.range = state.envRange;
      renderLocationEnvCharts();
      if (state.view === 'analysis') {
        $('envRange').value = state.envRange;
        renderIntervalChart();
      }
    });
    $('btnLocEnvEdit').addEventListener('click', function () {
      var locId = locEnvModalState.locationId;
      if (!locId) return;
      var day = $('locEnvEditDate').value || todayInput();
      openEnvModal(locId, day);
    });
    $('envMonthPrev').addEventListener('click', function () { shiftEnvMonth(-1); });
    $('envMonthNext').addEventListener('click', function () { shiftEnvMonth(1); });

    // 植物表单：地点下拉 + 就地新建
    $('plantLocationId').addEventListener('change', function (e) {
      toggleNewLocationInput(e.target.value === '__new');
    });
    $('btnCancelNewLocation').addEventListener('click', function () {
      fillPlantLocationSelect('');
      toggleNewLocationInput(false);
    });
    $('btnBackPlants').addEventListener('click', function () { setView('plants'); });
    $('btnAddPhoto').addEventListener('click', function () { openPhotoModal(state.currentPlantId); });
    $('btnPlantQuickLog').addEventListener('click', function () { openLogModal(state.currentPlantId, null); });
    $('btnRefLogs').addEventListener('click', function () { openRefLogsModal(state.currentPlantId); });

    $('plantSearch').addEventListener('input', function (e) {
      state.filters.search = e.target.value;
      renderPlants();
    });
    $('plantFilter').addEventListener('change', function (e) {
      state.filters.plant = e.target.value;
      renderPlants();
    });
    $('plantLocationFilter').addEventListener('change', function (e) {
      state.filters.location = e.target.value;
      renderPlants();
    });
    var plantSortSel = $('plantSort');
    if (plantSortSel) {
      plantSortSel.addEventListener('change', function (e) {
        state.filters.plantSort = e.target.value;
        renderPlants();
      });
    }
    var plantSortDefaultBtn = $('plantSortDefault');
    if (plantSortDefaultBtn) {
      plantSortDefaultBtn.addEventListener('click', function () { saveSortDefault('plant'); });
    }
    $('logLocationFilter').addEventListener('change', function (e) {
      state.filters.logLocation = e.target.value;
      renderRecords();
    });

    $('logPlantFilter').addEventListener('change', function (e) {
      state.filters.logPlant = e.target.value;
      renderRecords();
    });
    $('logTypeFilter').addEventListener('change', function (e) {
      state.filters.logType = e.target.value;
      renderRecords();
    });
    $('logRangeFilter').addEventListener('change', function (e) {
      state.filters.logRange = e.target.value;
      renderRecords();
    });

    Array.prototype.forEach.call(document.querySelectorAll('#plantTabs .subtab'), function (b) {
      b.addEventListener('click', function () {
        state.plantTab = b.getAttribute('data-tab');
        renderPlantDetail();
      });
    });

    $('analysisPlant').addEventListener('change', function (e) {
      state.analysisPlant = e.target.value;
      renderAnalysisSummary();
      renderIntervalChart();
    });
    $('heatYear').addEventListener('change', function (e) {
      state.heatYear = parseInt(e.target.value, 10);
      renderHeatmap();
    });

    // 数据管理
    $('btnExport').addEventListener('click', function () { doExport('full', $('btnExport')); });
    $('btnExportData').addEventListener('click', function () { doExport('data', $('btnExportData')); });
    $('btnExportPhotos').addEventListener('click', function () { doExport('photos', $('btnExportPhotos')); });
    $('btnExportAll').addEventListener('click', function () { doExport('full', $('btnExportAll')); });
    $('btnExportAllPhotos').addEventListener('click', function () { doExport('photos-all', $('btnExportAllPhotos')); });
    $('btnSetBackupDir').addEventListener('click', chooseBackupDir);
    $('btnClearBackupDir').addEventListener('click', clearBackupDir);
    $('btnImport').addEventListener('click', function () {
      setView('data');
      setTimeout(pickImportFiles, 120);
    });
    $('btnPickImport').addEventListener('click', pickImportFiles);
    $('importFile').addEventListener('change', function (e) {
      // 先拷成数组，再清空 input（清空会让 FileList 变空）
      var files = Array.prototype.slice.call(e.target.files || []);
      e.target.value = '';
      if (files.length) doImport(files);
    });
    $('btnImportMerge').addEventListener('click', function () { runImport('merge'); });
    $('btnImportOverwrite').addEventListener('click', function () { runImport('overwrite'); });
    $('btnClearAll').addEventListener('click', function () {
      confirmDialog('清空全部数据', '将删除所有植物、养护记录与照片，且无法恢复。建议先导出备份。', function () {
        DB.clearAll().then(function () {
          PH.revokePrefix('thumb:');
          PH.revokePrefix('full:');
          state.currentPlantId = null;
          toast('已清空全部数据', 'ok');
          return refresh();
        }).then(function () {
          setView('overview');
        });
      }, '清空');
    });
    $('btnLoadSample').addEventListener('click', doLoadSample);

    // 数据页页内标签与照片库
    $('dataTabs').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.subtab') : null;
      if (!b || !b.getAttribute('data-dtab')) return;
      setDataTab(b.getAttribute('data-dtab'));
    });

    // 地点页页内标签：地点 / 城市天气
    $('locationTabs').addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.subtab') : null;
      if (!b || !b.getAttribute('data-ltab')) return;
      setLocationTab(b.getAttribute('data-ltab'));
    });
    $('cityTrendCity').addEventListener('change', function (e) {
      state.cityTrendCity = e.target.value;
      renderCityTrend();
    });
    $('cityTrendRange').addEventListener('change', function (e) {
      state.cityTrendRange = e.target.value;
      renderCityTrend();
    });
    $('cityTrendOverlay').addEventListener('change', function (e) {
      state.cityTrendOverlay = !!e.target.checked;
      renderCityTrend();
    });
    $('photoViewMode').addEventListener('change', function (e) {
      state.photoView = e.target.value;
      renderPhotoLibrary();
    });
    $('photoPlantFilter').addEventListener('change', function (e) {
      state.photoPlant = e.target.value;
      renderPhotoLibrary();
    });
    $('photoLocationFilter').addEventListener('change', function (e) {
      state.photoLocation = e.target.value;
      renderPhotoLibrary();
    });
    $('btnPhotoSelectAll').addEventListener('click', function () {
      var keys = state.photoLibKeys || [];
      var selected = Object.keys(state.photoSel).filter(function (k) { return state.photoSel[k]; }).length;
      if (keys.length && selected >= keys.length) {
        state.photoSel = {};
      } else {
        state.photoSel = {};
        keys.forEach(function (k) { state.photoSel[k] = true; });
      }
      Array.prototype.forEach.call(document.querySelectorAll('#photoLibrary .photo-tile'), function (tile) {
        var on = !!state.photoSel[tile.getAttribute('data-key')];
        tile.classList.toggle('is-checked', on);
        var check = tile.querySelector('.photo-check');
        if (check) check.textContent = on ? '✓' : '';
      });
      syncPhotoBulkBar();
    });
    $('btnPhotoRemove').addEventListener('click', removeSelectedPhotoRefs);
    $('btnPhotoLibGoPlants').addEventListener('click', function () { setView('plants'); });

    // 弹窗关闭：只响应显式关闭按钮，点遮罩不关闭，避免未保存内容丢失
    Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
      b.addEventListener('click', function () {
        var id = b.getAttribute('data-close');
        if (id === 'modalLightbox') state.lightbox.compare = false;
        closeModal(id);
      });
    });

    // 植物表单
    $('formPlant').addEventListener('submit', savePlantForm);
    ['plantTempMin', 'plantTempMax'].forEach(function (id) {
      var el = $(id);
      if (el) el.addEventListener('input', syncPlantTempInputs);
    });
    ['plantTempAlarmLow', 'plantTempAlarmHigh'].forEach(function (id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener('input', function () {
        el.setAttribute('data-auto', el.value.trim() === '' ? '1' : '0');
        updatePlantTempHint();
      });
    });

    // 拆分植物
    $('formSplit').addEventListener('submit', submitSplitForm);
    Array.prototype.forEach.call(document.querySelectorAll('input[name="splitLogMode"]'), function (r) {
      r.addEventListener('change', syncSplitForm);
    });
    $('splitDay').addEventListener('input', syncSplitForm);
    $('splitDay').addEventListener('change', syncSplitForm);
    $('btnAddBand').addEventListener('click', function () { addBandRow(null); });
    $('btnPickCover').addEventListener('click', function () { $('plantCoverFile').click(); });
    $('plantCoverFile').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (file) handleCoverPick(file);
    });
    $('btnClearCover').addEventListener('click', function () {
      state.pendingCover = null;
      var preview = $('plantCoverPreview');
      clear(preview);
      preview.textContent = '未选择';
      $('btnClearCover').hidden = true;
      $('plantCoverFile').value = '';
    });

    // 记录表单
    $('formLog').addEventListener('submit', saveLogForm);
    Array.prototype.forEach.call(document.querySelectorAll('#logTypePicker .type-chip'), function (b) {
      b.addEventListener('click', function () { toggleLogType(b.getAttribute('data-type')); });
    });

    // 引用复制
    $('formRefLogs').addEventListener('submit', saveRefLogs);
    $('refSourcePlant').addEventListener('change', computeRefPreview);
    $('refRange').addEventListener('change', computeRefPreview);
    Array.prototype.forEach.call($('refTypePicker').querySelectorAll('.type-chip'), function (b) {
      b.addEventListener('click', function () {
        var type = b.getAttribute('data-type');
        var idx = refModalState.types.indexOf(type);
        if (idx >= 0) refModalState.types.splice(idx, 1);
        else refModalState.types.push(type);
        syncRefTypeChips();
        computeRefPreview();
      });
    });
    $('btnPickLogPhoto').addEventListener('click', function () { $('logPhotoFile').click(); });
    $('logPhotoFile').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (file) handleLogPhotoPick(file);
    });

    // 照片表单
    $('formPhoto').addEventListener('submit', savePhotoForm);

    // 图片查看
    $('lightboxPrev').addEventListener('click', function () { stepLightbox(-1); });
    $('lightboxNext').addEventListener('click', function () { stepLightbox(1); });
    $('btnLightboxCover').addEventListener('click', setLightboxCover);
    $('btnLightboxLink').addEventListener('click', openPhotoLinkModal);
    $('formPhotoLink').addEventListener('submit', savePhotoLink);
    $('btnLightboxRotateLeft').addEventListener('click', function () { rotateLightbox(-90); });
    $('btnLightboxRotateRight').addEventListener('click', function () { rotateLightbox(90); });
    $('btnLightboxRotateReset').addEventListener('click', function () { rotateLightbox(-lightboxAngle()); });
    $('btnLightboxZoomIn').addEventListener('click', function () { zoomLightbox(0.25); });
    $('btnLightboxZoomOut').addEventListener('click', function () { zoomLightbox(-0.25); });
    $('btnLightboxZoomFit').addEventListener('click', fitLightbox);
    $('lightboxImg').addEventListener('load', applyLightboxRotation);
    $('lightboxImg').addEventListener('dblclick', fitLightbox);

    var zoomDrag = null;
    var lightboxImg = $('lightboxImg');
    // 阻止浏览器原生的图片拖拽，否则真实鼠标拖动会触发 dragstart 而不是 pointermove
    lightboxImg.addEventListener('dragstart', function (e) { e.preventDefault(); });
    lightboxImg.addEventListener('pointerdown', function (e) {
      var z = lightboxZoom();
      if (z.scale <= 1 || e.button > 0) return;
      zoomDrag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, ox: z.x, oy: z.y };
      lightboxImg.setPointerCapture(e.pointerId);
      lightboxImg.classList.add('is-dragging');
    });
    lightboxImg.addEventListener('pointermove', function (e) {
      if (!zoomDrag || e.pointerId !== zoomDrag.id) return;
      var z = lightboxZoom();
      saveLightboxZoom({
        scale: z.scale,
        x: zoomDrag.ox + (e.clientX - zoomDrag.sx),
        y: zoomDrag.oy + (e.clientY - zoomDrag.sy)
      });
      applyLightboxTransform();
    });
    function endZoomDrag(e) {
      if (!zoomDrag || e.pointerId !== zoomDrag.id) return;
      zoomDrag = null;
      lightboxImg.classList.remove('is-dragging');
      try { lightboxImg.releasePointerCapture(e.pointerId); } catch (err) { /* noop */ }
    }
    lightboxImg.addEventListener('pointerup', endZoomDrag);
    lightboxImg.addEventListener('pointercancel', endZoomDrag);
    $('btnLightboxCompare').addEventListener('click', function () {
      var lb = state.lightbox;
      lb.compare = !lb.compare;
      $('lightboxCompare').hidden = !lb.compare;
      $('btnLightboxCompare').textContent = lb.compare ? '收起对比' : '对比首张';
      renderLightbox();
    });
    $('btnLightboxDelete').addEventListener('click', function () {
      var lb = state.lightbox;
      var cur = lb.list[lb.index];
      if (!cur) return;

      var ids = photoPlantIds(cur);
      var ownerId = ids.indexOf(lb.viewPlantId) >= 0 ? lb.viewPlantId : (ids[0] || cur.plantId);
      var others = ids.filter(function (id) { return id !== ownerId; });
      var coverUsed = state.plants.some(function (p) {
        return p.coverPhotoId === cur.id && (p.id === ownerId);
      });

      var doRemove = function () {
        DB.removePhotoRef(cur.id, ownerId).then(function (res) {
          PH.revoke('thumb:' + cur.id);
          PH.revoke('full:' + cur.id);

          var jobs = Promise.resolve();

          // 无论是否还有别株在用，移除后这株的封面都不能再指向它
          var ownerPlant = findPlant(ownerId);
          if (ownerPlant && ownerPlant.coverPhotoId === cur.id) {
            ownerPlant.coverPhotoId = '';
            ownerPlant.updatedAt = localIso(new Date());
            jobs = jobs.then(function () { return DB.savePlant(ownerPlant); });
          }

          if (res.removed) {
            // 文件真的被删了：清掉所有指向它的封面与记录引用，避免出现破图
            var touchedPlants = state.plants.filter(function (p) {
              return p.coverPhotoId === cur.id && p.id !== ownerId;
            });
            touchedPlants.forEach(function (p) {
              p.coverPhotoId = '';
              p.updatedAt = localIso(new Date());
            });
            var touchedLogs = state.logs.filter(function (l) { return l.photoId === cur.id; });
            touchedLogs.forEach(function (l) { l.photoId = ''; });
            if (touchedPlants.length) jobs = jobs.then(function () { return DB.savePlants(touchedPlants); });
            if (touchedLogs.length) jobs = jobs.then(function () { return DB.saveLogs(touchedLogs); });
          }

          return jobs.then(function () {
            closeModal('modalLightbox');
            if (res.removed) {
              toast('照片已删除' + (res.blobDeleted ? '' : '（文件仍被其它照片共用）'), 'ok');
            } else {
              toast('已从「' + plantName(ownerId) + '」移除，另外 ' + res.remaining + ' 株仍在用', 'ok');
            }
            return refresh();
          });
        }).catch(function (err) {
          console.error('[PJ] 删除照片失败', err);
          toast('删除失败：' + (err && err.message ? err.message : err), 'error');
        });
      };

      if (others.length) {
        confirmDialog(
          '移除这张照片？',
          '它还被 ' + others.length + ' 株植物使用（' + others.map(plantName).join('、') +
            '）。保存后只从「' + plantName(ownerId) + '」里移除，其它植物不受影响。',
          doRemove,
          '仅移除'
        );
      } else {
        confirmDialog(
          '删除照片',
          '这是最后一次引用，删除后文件也会一并清理' +
            (coverUsed ? '，并清空它的封面设置' : '') + '。',
          doRemove,
          '彻底删除'
        );
      }
    });

    // 确认框
    $('btnConfirmOk').addEventListener('click', function () {
      var fn = state.confirmAction;
      state.confirmAction = null;
      closeModal('modalConfirm');
      if (typeof fn === 'function') fn();
    });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var open = ['modalPlant', 'modalSplit', 'modalLog', 'modalRefLogs', 'modalPhoto', 'modalPhotoLink', 'modalLocation', 'modalLocTemp', 'modalEnv', 'modalLocationEnv', 'modalLightbox', 'modalConfirm', 'modalImportMode'].filter(function (id) {
          var m = $(id);
          return m && !m.hidden;
        });
        if (open.length) { closeAllModals(); return; }
      }
      if (!$('modalLightbox').hidden) {
        if (e.key === 'ArrowLeft') stepLightbox(-1);
        if (e.key === 'ArrowRight') stepLightbox(1);
      }
    });

    var ellipsisTimer = null;
    global.addEventListener('resize', function () {
      CH.resizeAll();
      // 宽度变化会改变截断情况，重算一次悬停提示
      if (ellipsisTimer) clearTimeout(ellipsisTimer);
      ellipsisTimer = setTimeout(function () { syncEllipsisTitles(); }, 120);
      // 旋转状态下窗口尺寸变化，重新计算可用的显示范围
      if (!$('modalLightbox').hidden) applyLightboxRotation();
    });
  }

  /* ================= 启动 ================= */

  function setBootNotice(text, isError, hide) {
    var box = $('bootNotice');
    if (!box) return;
    if (hide) { box.hidden = true; return; }
    box.hidden = false;
    box.textContent = text;
    box.classList.toggle('is-error', !!isError);
  }

  /* ================= 日期控件增强：点击默认聚焦并选中「日」 ================= */

  function pad2Date(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function buildDateIso(y, mo, d, h, mi, kind) {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    var dt = new Date(y, mo - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    var base = y + '-' + pad2Date(mo) + '-' + pad2Date(d);
    if (kind === 'date') return base;
    if (h === null || h === undefined || h < 0 || h > 23 || mi < 0 || mi > 59) return null;
    return base + 'T' + pad2Date(h) + ':' + pad2Date(mi);
  }

  function parseDateDisplay(text, kind) {
    var s = String(text === null || text === undefined ? '' : text).trim();
    if (!s) return { empty: true, iso: '' };
    var m;
    if (kind === 'date') {
      m = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/.exec(s);
      if (!m) return null;
      var iso = buildDateIso(Number(m[1]), Number(m[2]), Number(m[3]), null, null, 'date');
      return iso ? { empty: false, iso: iso } : null;
    }
    m = /^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})[ T](\d{1,2}):(\d{2})(?::\d{2})?$/.exec(s);
    if (!m) return null;
    var iso2 = buildDateIso(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), 'datetime-local');
    return iso2 ? { empty: false, iso: iso2 } : null;
  }

  function isoToDateDisplay(iso, kind) {
    if (!iso) return '';
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(iso));
    if (!m) return '';
    var out = m[1] + '/' + m[2] + '/' + m[3];
    if (kind === 'datetime-local') out += ' ' + (m[4] || '00') + ':' + (m[5] || '00');
    return out;
  }

  function enhanceDateControl(el) {
    if (!el || el.dataset.dateProxy === '1') return;
    var kind = el.type;
    if (kind !== 'date' && kind !== 'datetime-local') return;
    if (!el.parentNode) return;

    var wrap = mk('span', 'date-field-wrap');
    el.parentNode.insertBefore(wrap, el);

    var valueDesc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    function nativeGet() { return valueDesc.get.call(el); }
    function nativeSet(v) { valueDesc.set.call(el, v); }

    var proxy = mk('input', 'date-proxy-input');
    proxy.type = 'text';
    proxy.autocomplete = 'off';
    proxy.spellcheck = false;
    proxy.placeholder = kind === 'datetime-local' ? 'YYYY/MM/DD HH:mm' : 'YYYY/MM/DD';
    proxy.title = (kind === 'datetime-local' ? '年/月/日 时:分' : '年/月/日') + '，点击默认选中「日」，也可点击年或月单独修改';
    var aria = el.getAttribute('aria-label');
    if (aria) proxy.setAttribute('aria-label', aria);
    if (el.required) proxy.setAttribute('aria-required', 'true');
    if (el.disabled) proxy.disabled = true;
    if (el.readOnly) proxy.readOnly = true;

    var btnEl = mk('button', 'date-picker-btn');
    btnEl.type = 'button';
    btnEl.tabIndex = -1;
    btnEl.setAttribute('aria-label', '打开日历选择');
    btnEl.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>';

    wrap.appendChild(proxy);
    wrap.appendChild(btnEl);
    wrap.appendChild(el);

    el.classList.add('date-native');
    el.dataset.dateProxy = '1';
    el.setAttribute('tabindex', '-1');
    el.setAttribute('aria-hidden', 'true');

    var syncingFromProxy = false;
    var pointerDown = false;

    function emitNative(type) {
      syncingFromProxy = true;
      try {
        el.dispatchEvent(new Event(type, { bubbles: true }));
      } finally {
        syncingFromProxy = false;
      }
    }

    function syncProxyFromNative() {
      proxy.value = isoToDateDisplay(nativeGet(), kind);
      proxy.classList.remove('is-invalid');
    }

    function selectDayPart() {
      var v = proxy.value || '';
      try {
        if (v.length >= 10) proxy.setSelectionRange(8, 10);
        else proxy.setSelectionRange(v.length, v.length);
      } catch (err) { /* noop */ }
    }

    function commitValue(iso, emitEvents) {
      if (nativeGet() === iso) return false;
      nativeSet(iso);
      if (emitEvents) {
        // 与原生 date 控件一致：数值变化时立即触发 input + change，联动界面实时刷新（如城市天气自动带出）
        emitNative('input');
        emitNative('change');
      }
      return true;
    }

    // 保留原 input 的 value 读写（业务代码仍拿到 YYYY-MM-DD / YYYY-MM-DDTHH:mm），同时同步显示层
    try {
      Object.defineProperty(el, 'value', {
        configurable: true,
        enumerable: true,
        get: function () { return valueDesc.get.call(el); },
        set: function (v) {
          valueDesc.set.call(el, v);
          syncProxyFromNative();
        }
      });
    } catch (err) { /* noop */ }

    el.addEventListener('input', function () {
      if (syncingFromProxy) return;
      syncProxyFromNative();
    });
    el.addEventListener('change', function () {
      if (syncingFromProxy) return;
      syncProxyFromNative();
    });

    proxy.addEventListener('focus', function () {
      // 键盘 Tab 聚焦时默认选中「日」；鼠标点击交给 click 判断（datetime-local 点时间区域时保留光标）
      if (!pointerDown) selectDayPart();
    });
    proxy.addEventListener('mousedown', function () {
      pointerDown = true;
    });
    proxy.addEventListener('mouseup', function () {
      pointerDown = false;
    });
    proxy.addEventListener('click', function (ev) {
      if (document.activeElement !== proxy) proxy.focus();
      pointerDown = false;
      var v = proxy.value || '';
      var seg = 'day';
      if (v.length >= 10) {
        try {
          var cs = window.getComputedStyle(proxy);
          var ctx = window.__dateMeasureCtx || (window.__dateMeasureCtx = document.createElement('canvas').getContext('2d'));
          ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
          var padLeft = parseFloat(cs.paddingLeft) || 0;
          var x = ev.clientX - proxy.getBoundingClientRect().left - padLeft;
          var w = function (n) { return ctx.measureText(v.slice(0, n)).width; };
          var wYearEnd = w(4);
          var wMonthStart = w(5);
          var wMonthEnd = w(7);
          var wDayStart = w(8);
          var wDayEnd = w(10);
          if (x >= 0 && x <= wYearEnd) seg = 'year';
          else if (x >= wMonthStart && x <= wMonthEnd) seg = 'month';
          else if (x >= wDayStart && x <= wDayEnd) seg = 'day';
          else if (x > wDayEnd && kind === 'datetime-local' && v.length > 10) seg = 'time';
          else seg = 'day';
        } catch (err) { seg = 'day'; }
      }
      // datetime-local 点击「时:分」区域（或其后空白）时保留默认光标，方便修改时间
      if (seg === 'time') return;
      var range = seg === 'year' ? [0, Math.min(4, v.length)]
        : (seg === 'month' ? [5, Math.min(7, v.length)] : [8, Math.min(10, v.length)]);
      if (!v.length) range = [0, 0];
      try { proxy.setSelectionRange(range[0], range[1]); } catch (err) { /* noop */ }
    });
    proxy.addEventListener('input', function () {
      var parsed = parseDateDisplay(proxy.value, kind);
      if (parsed === null) {
        proxy.classList.add('is-invalid');
        return;
      }
      proxy.classList.remove('is-invalid');
      commitValue(parsed.empty ? '' : parsed.iso, true);
    });
    proxy.addEventListener('blur', function () {
      var parsed = parseDateDisplay(proxy.value, kind);
      if (parsed === null) {
        // 非法输入：恢复为当前合法值，避免把无效文本带入业务逻辑
        proxy.value = isoToDateDisplay(nativeGet(), kind);
        proxy.classList.remove('is-invalid');
      } else {
        commitValue(parsed.empty ? '' : parsed.iso, true);
        proxy.value = isoToDateDisplay(nativeGet(), kind);
      }
    });
    proxy.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      // 上/下键只调整当前选中的年/月/日单元，不干扰时:分编辑
      var ss = proxy.selectionStart;
      var se = proxy.selectionEnd;
      if (ss === null || ss === undefined) return;
      var seg = '';
      if (ss === 0 && se === 4) seg = 'year';
      else if (ss === 5 && se === 7) seg = 'month';
      else if (ss === 8 && se === 10) seg = 'day';
      else if (ss === se) {
        if (ss <= 4) seg = 'year';
        else if (ss <= 7) seg = 'month';
        else if (ss <= 10) seg = 'day';
      }
      if (!seg) return;
      var parsed = parseDateDisplay(proxy.value, kind);
      if (!parsed || parsed.empty) return;
      var m = /^(\d{4})-(\d{2})-(\d{2})(T\d{2}:\d{2})?/.exec(parsed.iso);
      if (!m) return;
      var delta = e.key === 'ArrowUp' ? 1 : -1;
      var y = Number(m[1]);
      var mo = Number(m[2]);
      var d = Number(m[3]);
      if (seg === 'day') {
        var nd = new Date(y, mo - 1, d + delta);
        y = nd.getFullYear();
        mo = nd.getMonth() + 1;
        d = nd.getDate();
      } else if (seg === 'month') {
        var nm = new Date(y, mo - 1 + delta, 1);
        y = nm.getFullYear();
        mo = nm.getMonth() + 1;
        var dimM = new Date(y, mo, 0).getDate();
        d = Math.min(d, dimM);
      } else {
        y += delta;
        var dimY = new Date(y, mo, 0).getDate();
        d = Math.min(d, dimY);
      }
      e.preventDefault();
      var next = y + '-' + pad2Date(mo) + '-' + pad2Date(d) +
        (kind === 'datetime-local' ? (m[4] || 'T00:00') : '');
      proxy.value = isoToDateDisplay(next, kind);
      if (commitValue(next, true)) proxy.classList.remove('is-invalid');
      var r = seg === 'year' ? [0, 4] : (seg === 'month' ? [5, 7] : [8, 10]);
      try { proxy.setSelectionRange(r[0], r[1]); } catch (err) { /* noop */ }
    });

    btnEl.addEventListener('click', function () {
      try {
        if (typeof el.showPicker === 'function') el.showPicker();
        else { el.focus(); el.click(); }
      } catch (err) {
        try { el.focus(); el.click(); } catch (err2) { /* noop */ }
      }
    });

    syncProxyFromNative();
  }

  function enhanceDateControls() {
    // 触屏手机保留系统原生日历/滚轮选择器；桌面端统一用可选中「日」的代理输入框
    try {
      if (window.matchMedia &&
          window.matchMedia('(pointer: coarse)').matches &&
          !window.matchMedia('(any-pointer: fine)').matches) {
        return;
      }
    } catch (err) { /* noop */ }
    var list = document.querySelectorAll('input[type="date"], input[type="datetime-local"]');
    Array.prototype.forEach.call(list, enhanceDateControl);
  }

  function boot() {
    enhanceDateControls();
    bindEvents();
    // 兜底：脚本都跑起来了但启动流程卡住（比如本地存储无响应）时，10 秒后给个明确提示
    var bootTimer = setTimeout(function () {
      setBootNotice('加载较慢或本地存储无响应，请稍候或刷新重试', true);
    }, 10000);
    DB.init().then(function (res) {
      state.storeMode = res.mode;
      if (res.mode === 'ls') {
        var banner = $('bannerWarn');
        banner.hidden = false;
        banner.textContent = '当前浏览器禁用或无法打开 IndexedDB，已降级为 localStorage：文字记录可用，但无法保存照片。建议刷新重试，或用 Chrome / Edge 打开；本地可在目录下执行 python -m http.server 后访问 http://localhost:8000。';
      }
      return loadBackupDir();
    }).then(function () {
      return refresh();
    }).then(function () {
      setView('overview');
      clearTimeout(bootTimer);
      setBootNotice('', false, true);
      if (window.PJCharts && typeof window.PJCharts.preload === 'function') {
        window.PJCharts.preload();
      }
    }).catch(function (err) {
      clearTimeout(bootTimer);
      console.error('[PJ] 初始化失败', err);
      setBootNotice('加载失败：' + (err && err.message ? err.message : '未知错误') + '（可刷新重试）', true);
      toast('初始化失败：' + (err && err.message ? err.message : err), 'error');
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
