/* sample/sample.js —— 示例数据：4 个地点 / 4 株植物、约 70 天养护记录、Canvas 生成的占位照片
 * 地点温度按地点扇出，同地点的植物各自得到一条温度记录
 * 照片全部由 Canvas 现场绘制，不依赖任何外部图片
 * 暴露 window.PJSample
 */
(function (global) {
  'use strict';

  var DAY = 86400000;

  var LOCATIONS = [
    { name: '客厅南窗', orientation: '朝南', ventilation: '通风良好', note: '午后阳光较强，夏天拉纱帘' },
    { name: '阳台东侧', orientation: '朝东', ventilation: '通风良好', note: '早上有两小时直射光' },
    { name: '书房书架', orientation: '无自然光', ventilation: '偶尔开窗', note: '靠北墙，靠灯光补光' },
    { name: '卧室角落', orientation: '朝北', ventilation: '较闷', note: '暖气片旁边，冬天偏干' }
  ];

  var PLANTS = [
    {
      name: '龟背竹', species: 'Monstera deliciosa', location: '客厅南窗',
      light: 'diffuse', lightMin: 4, lightMax: 6,
      note: '喜欢湿润但不积水，每周转一次盆让它受光均匀。', water: 7, fert: 24, pottedAt: -420,
      waterRule: {
        minDays: 6, maxDays: 9,
        bands: [
          { tempMin: 28, minDays: 5, maxDays: 7 },
          { tempMax: 16, minDays: 9, maxDays: 12 }
        ]
      },
      fertRule: {
        minDays: 20, maxDays: 30,
        // 温度分档按「同一档同时填浇水与施肥」配对，因此两边的温度边界必须一致
        bands: [
          { tempMin: 28, minDays: 15, maxDays: 22 },
          { tempMax: 16, minDays: 30, maxDays: 45 }
        ]
      },
      palette: { bg1: '#E7F6EF', bg2: '#CBEBDD', leaf: { h: 148, s: 52 }, pot: '#C0784B' }, size: 1
    },
    {
      name: '琴叶榕', species: 'Ficus lyrata', location: '阳台东侧',
      light: 'direct', lightMin: 6, lightMax: 8,
      note: '怕闷根，土干透再浇；冬天减少施肥。', water: 9, fert: 30, pottedAt: -300,
      waterRule: {
        minDays: 8, maxDays: 12,
        bands: [
          { tempMin: 30, minDays: 6, maxDays: 9 },
          { tempMax: 15, minDays: 12, maxDays: 16 }
        ]
      },
      fertRule: { minDays: 25, maxDays: 40 },
      palette: { bg1: '#F1F7E9', bg2: '#DCEBC6', leaf: { h: 96, s: 45 }, pot: '#B26A4A' }, size: 1.15
    },
    {
      name: '绿萝', species: 'Epipremnum aureum', location: '书房书架',
      light: 'curtain', lightMin: 3, lightMax: 5,
      note: '水培土培都试过，土培长势更稳。', water: 5, fert: 21, pottedAt: -200,
      waterRule: { minDays: 4, maxDays: 6 },
      fertRule: { minDays: 18, maxDays: 24 },
      palette: { bg1: '#EAF7F2', bg2: '#CFEEDE', leaf: { h: 132, s: 48 }, pot: '#D08A5A' }, size: 0.85
    },
    {
      name: '虎皮兰', species: 'Sansevieria trifasciata', location: '客厅南窗',
      light: 'shade', lightMin: 1, lightMax: 2,
      note: '非常耐旱，一个月浇一次也不怕。', water: 18, fert: 45, pottedAt: -520,
      waterRule: { minDays: 15, maxDays: 22 },
      fertRule: { minDays: 40, maxDays: 60 },
      palette: { bg1: '#EEF5EE', bg2: '#D6E7D6', leaf: { h: 110, s: 38 }, pot: '#A9755B' }, size: 0.95
    }
  ];

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function iso(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':00';
  }

  function dayKeyOf(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function dayOffset(days, hour) {
    var d = new Date();
    d.setHours(hour === undefined ? 9 : hour, Math.floor(Math.random() * 50), 0, 0);
    d = new Date(d.getTime() - days * DAY);
    return d;
  }

  /* ---------------- Canvas 占位照片 ---------------- */

  function paint(canvas, seed, growth, palette) {
    var ctx = canvas.getContext('2d');
    var W = canvas.width;
    var H = canvas.height;

    var bgg = ctx.createLinearGradient(0, 0, W, H);
    bgg.addColorStop(0, palette.bg1);
    bgg.addColorStop(1, palette.bg2);
    ctx.fillStyle = bgg;
    ctx.fillRect(0, 0, W, H);

    var rg = ctx.createRadialGradient(W * 0.72, H * 0.12, 0, W * 0.72, H * 0.12, W * 0.72);
    rg.addColorStop(0, 'rgba(255,255,255,0.62)');
    rg.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, W, H);

    // 花盆
    var potW = W * 0.26;
    var potH = H * 0.2;
    var cx = W * 0.5;
    var baseY = H * 0.84;

    ctx.fillStyle = palette.pot;
    ctx.beginPath();
    ctx.moveTo(cx - potW / 2, baseY - potH);
    ctx.lineTo(cx + potW / 2, baseY - potH);
    ctx.lineTo(cx + potW * 0.37, baseY);
    ctx.lineTo(cx - potW * 0.37, baseY);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(0,0,0,0.16)';
    ctx.beginPath();
    ctx.ellipse(cx, baseY, potW * 0.42, potH * 0.1, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = '#5B4636';
    ctx.beginPath();
    ctx.ellipse(cx, baseY - potH, potW * 0.5, potH * 0.13, 0, 0, Math.PI * 2);
    ctx.fill();

    // 叶片
    var leaves = 5 + Math.round(growth * 4);
    var rand = mulberry(seed);
    for (var i = 0; i < leaves; i += 1) {
      var side = i % 2 === 0 ? 1 : -1;
      var angle = (-Math.PI / 2) + side * (0.35 + rand() * 0.85) * (0.6 + growth * 0.4);
      var len = H * (0.16 + rand() * 0.14) * (0.6 + growth * 0.6);
      var startX = cx + (rand() - 0.5) * potW * 0.4;
      var startY = baseY - potH + H * 0.02;
      var endX = startX + Math.cos(angle) * len;
      var endY = startY + Math.sin(angle) * len;

      ctx.strokeStyle = 'rgba(35,86,64,0.75)';
      ctx.lineWidth = Math.max(1.5, W * 0.006);
      ctx.beginPath();
      ctx.moveTo(startX, startY);
      ctx.quadraticCurveTo(startX + Math.cos(angle) * len * 0.6, startY + Math.sin(angle) * len * 0.5, endX, endY);
      ctx.stroke();

      var lw = W * (0.055 + rand() * 0.035) * (0.7 + growth * 0.5);
      var lh = lw * (1.5 + rand() * 0.6);
      var hue = palette.leaf.h + (rand() - 0.5) * 26;
      var sat = palette.leaf.s + (rand() - 0.5) * 14;

      ctx.save();
      ctx.translate(endX, endY);
      ctx.rotate(angle + Math.PI / 2);
      var lg = ctx.createLinearGradient(0, -lh / 2, 0, lh / 2);
      lg.addColorStop(0, 'hsl(' + hue + ', ' + sat + '%, 52%)');
      lg.addColorStop(1, 'hsl(' + (hue + 8) + ', ' + (sat + 6) + '%, 34%)');
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.ellipse(0, 0, lw, lh / 2, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 轻微暗角
    var vg = ctx.createRadialGradient(W / 2, H / 2, H * 0.3, W / 2, H / 2, H * 0.78);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(12,30,24,0.14)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }

  function mulberry(seed) {
    var t = seed >>> 0;
    return function () {
      t += 0x6D2B79F5;
      var r = t;
      r = Math.imul(r ^ (r >>> 15), r | 1);
      r ^= r + Math.imul(r ^ (r >>> 7), r | 61);
      return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makePhoto(seed, growth, palette) {
    var full = document.createElement('canvas');
    full.width = 1000;
    full.height = 750;
    paint(full, seed, growth, palette);

    var thumb = document.createElement('canvas');
    thumb.width = 320;
    thumb.height = 240;
    paint(thumb, seed, growth, palette);

    return Promise.all([
      global.PJPhoto.canvasBlob(full, 0.82),
      global.PJPhoto.canvasBlob(thumb, 0.78)
    ]).then(function (blobs) {
      return { blob: blobs[0], thumbBlob: blobs[1], w: 1000, h: 750, mime: 'image/jpeg' };
    });
  }

  /* ---------------- 组装数据 ---------------- */

  function build() {
    var now = Date.now();
    var plants = [];
    var logs = [];
    var photos = [];

    var stamp = iso(dayOffset(120, 9));
    var locations = LOCATIONS.map(function (def) {
      return {
        id: global.PJDB.uid('loc'),
        name: def.name,
        orientation: def.orientation,
        ventilation: def.ventilation,
        note: def.note,
        createdAt: stamp,
        updatedAt: stamp
      };
    });
    var locByName = {};
    locations.forEach(function (l) { locByName[l.name] = l; });
    var membersByLoc = {};

    PLANTS.forEach(function (def, pi) {
      var pid = global.PJDB.uid('plant');
      var createdAt = iso(dayOffset(Math.abs(def.pottedAt), 10));
      var pottedAt = new Date(now + def.pottedAt * DAY);
      var loc = locByName[def.location];
      if (loc) {
        membersByLoc[loc.id] = membersByLoc[loc.id] || [];
        membersByLoc[loc.id].push(pid);
      }
      plants.push({
        id: pid,
        name: def.name,
        species: def.species,
        locationId: loc ? loc.id : '',
        location: def.location,
        light: def.light,
        lightHoursMin: def.lightMin,
        lightHoursMax: def.lightMax,
        pottedAt: pottedAt.getFullYear() + '-' + pad(pottedAt.getMonth() + 1) + '-' + pad(pottedAt.getDate()),
        coverPhotoId: '',
        note: def.note,
        waterRule: def.waterRule || null,
        fertRule: def.fertRule || null,
        archived: false,
        createdAt: createdAt,
        updatedAt: createdAt
      });

      var days = 70;
      var jitter = (pi * 3) % 5;

      for (var d = days; d >= 0; d -= def.water + ((d + jitter) % 3) - 1) {
        var dt = dayOffset(d, 8 + (d % 5));
        logs.push({
          id: global.PJDB.uid('log'),
          plantId: pid,
          type: 'water',
          at: iso(dt),
          value: 200 + (d % 4) * 50,
          note: d % 21 === 0 ? '盆底有水流出，暂时不追肥' : '',
          photoId: '',
          createdAt: iso(dt)
        });
      }

      for (var f = days; f >= 0; f -= def.fert + (f % 7)) {
        var ft = dayOffset(f, 10);
        logs.push({
          id: global.PJDB.uid('log'),
          plantId: pid,
          type: 'fertilize',
          at: iso(ft),
          value: 2 + (f % 3),
          note: f % 14 === 0 ? '稀释液肥，薄肥勤施' : '',
          photoId: '',
          createdAt: iso(ft)
        });
      }

      logs.push({
        id: global.PJDB.uid('log'),
        plantId: pid,
        type: 'repot',
        at: iso(dayOffset(55, 11)),
        value: 18 + pi,
        note: '换了大一号的陶盆，配土加了珍珠岩',
        photoId: '',
        createdAt: iso(dayOffset(55, 11))
      });

      logs.push({
        id: global.PJDB.uid('log'),
        plantId: pid,
        type: 'prune',
        at: iso(dayOffset(32, 16)),
        value: null,
        note: '剪掉两片发黄的老叶',
        photoId: '',
        createdAt: iso(dayOffset(32, 16))
      });

      logs.push({
        id: global.PJDB.uid('log'),
        plantId: pid,
        type: 'note',
        at: iso(dayOffset(12, 20)),
        value: null,
        note: def.note,
        photoId: '',
        createdAt: iso(dayOffset(12, 20))
      });

      // 每株 3 张生长照片
      [60, 30, 3].forEach(function (offset, idx) {
        var taken = dayOffset(offset, 14);
        var seed = pi * 977 + idx * 131 + 7;
        photos.push({ pid: pid, takenAt: iso(taken), seed: seed, growth: 0.35 + idx * 0.32, palette: def.palette });
      });
    });

    // 地点温度：每个地点每 3 天记一次，扇出给该地点的所有植物（带 locationId + sourceId）
    locations.forEach(function (loc, li) {
      var members = membersByLoc[loc.id] || [];
      if (!members.length) return;
      for (var t = 70; t >= 0; t -= 3) {
        var tempDt = dayOffset(t, 15);
        var season = Math.sin((70 - t) / 70 * Math.PI * 0.6);
        var value = Math.round((18 + season * 8 + ((t * 7) % 5) * 0.4 + (li - 1.5) * 1.3) * 10) / 10;
        var sourceId = global.PJDB.uid('loctemp');
        members.forEach(function (pid) {
          logs.push({
            id: global.PJDB.uid('log'),
            plantId: pid,
            locationId: loc.id,
            sourceId: sourceId,
            type: 'temp',
            at: iso(tempDt),
            value: value,
            note: '',
            photoId: '',
            createdAt: iso(tempDt)
          });
        });
      }
    });

    // 每日环境：近 30 天，按地点特性给出日晒与补光，故意留几个空白天
    var ENV_PROFILES = {
      '客厅南窗': {
        sun: [{ start: '10:00', end: '15:00' }], level: 'glass', grow: [],
        highOff: 1.6, lowOff: 0.4, note: '纱帘半拉，午后有阳光'
      },
      '阳台东侧': {
        sun: [{ start: '07:30', end: '11:00' }], level: 'direct', grow: [],
        highOff: 2.2, lowOff: -0.6, note: ''
      },
      '书房书架': {
        sun: [], level: 'none', grow: [{ start: '18:00', end: '22:00' }],
        highOff: -0.8, lowOff: 0.2, note: '白天靠灯光补光'
      },
      '卧室角落': {
        sun: [{ start: '13:00', end: '15:30' }], level: 'curtain', grow: [],
        highOff: -0.4, lowOff: 0.8, note: ''
      }
    };

    var dailyEnv = [];
    locations.forEach(function (loc) {
      var prof = ENV_PROFILES[loc.name];
      if (!prof) return;
      for (var d = 29; d >= 0; d -= 1) {
        if (d % 11 === 5) continue;           // 故意缺几天，方便看空白天
        var dt = dayOffset(d, 20);
        var season = Math.sin(((30 - d) / 30) * Math.PI * 0.7);
        var high = Math.round((20 + season * 6 + prof.highOff) * 10) / 10;
        var low = Math.round((13 + season * 4 + prof.lowOff) * 10) / 10;
        if (low >= high) low = Math.round((high - 4) * 10) / 10;
        var key = dayKeyOf(dt);
        dailyEnv.push({
          id: global.PJDB.uid('env'),
          locationId: loc.id,
          locationDay: loc.id + '|' + key,
          day: key,
          tempHigh: high,
          tempLow: low,
          sunSegments: prof.sun,
          sunLevel: prof.level,
          growSegments: prof.grow,
          note: prof.note,
          createdAt: iso(dt),
          updatedAt: iso(dt)
        });
      }
    });

    return { plants: plants, locations: locations, dailyEnv: dailyEnv, logs: logs, photos: photos };
  }

  function load() {
    var base = build();
    return global.PJDB.clearAll().then(function () {
      return global.PJDB.saveLocations(base.locations);
    }).then(function () {
      return global.PJDB.saveDailyEnvs(base.dailyEnv);
    }).then(function () {
      return global.PJDB.savePlants(base.plants);
    }).then(function () {
      return global.PJDB.saveLogs(base.logs);
    }).then(function () {
      if (!global.PJDB.canPhotos()) {
        return {
          plants: base.plants.length,
          locations: base.locations.length,
          dailyEnv: base.dailyEnv.length,
          logs: base.logs.length,
          photos: 0
        };
      }
      return Promise.all(base.photos.map(function (meta, i) {
        return makePhoto(meta.seed, meta.growth, meta.palette).then(function (res) {
          return {
            id: global.PJDB.uid('photo'),
            plantId: meta.pid,
            takenAt: meta.takenAt,
            mime: res.mime,
            w: res.w,
            h: res.h,
            note: i === 2 ? '最近一次的样子' : (i === 0 ? '刚入手时的样子' : ''),
            blob: res.blob,
            thumbBlob: res.thumbBlob
          };
        });
      })).then(function (list) {
        // 每株的第一张照片设为封面
        var coverMap = {};
        list.forEach(function (p) {
          if (!coverMap[p.plantId]) coverMap[p.plantId] = p;
        });
        var tasks = base.plants.map(function (pl) {
          if (coverMap[pl.id]) {
            pl.coverPhotoId = coverMap[pl.id].id;
            return global.PJDB.savePlant(pl);
          }
          return Promise.resolve(null);
        });
        return global.PJDB.savePhotos(list).then(function () {
          return Promise.all(tasks);
        }).then(function () {
          return {
            plants: base.plants.length,
            locations: base.locations.length,
            dailyEnv: base.dailyEnv.length,
            logs: base.logs.length,
            photos: list.length
          };
        });
      });
    });
  }

  global.PJSample = { load: load, build: build };
})(window);
