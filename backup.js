/* backup.js —— 备份导出 / 导入迁移
 * 导出：plants + locations + logs + photos(base64 内联)，分片让出主线程
 * 导入：schema 校验 → 逐条容错 → 合并 / 覆盖 → 结果汇总
 *   schema 2 起包含 locations；schema 1 的老备份会把 plants[].location 文字自动建成地点
 * 暴露 window.PJBackup
 */
(function (global) {
  'use strict';

  var APP_ID = 'plant-journal';
  var SCHEMA = 8;   // 8：植物新增 tempComfortMin/Max 与 tempAlarmLow/High（温度舒适区间与红灯界限）
  var CHUNK = 12;

  var TYPES = ['water', 'fertilize', 'repot', 'prune', 'temp', 'note'];
  var SUN_LEVELS = ['direct', 'glass', 'curtain', 'diffuse', 'shade', 'none'];
  var TIME_RE = /^\d{1,2}:\d{2}$/;
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  // 文件名时间戳：本地时间 YYYY-MM-DD_HHmmss，同一天多次导出也不重名
  function stamp() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
      '_' + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
  }

  function yieldToMain() {
    return new Promise(function (resolve) { setTimeout(resolve, 0); });
  }

  function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

  function num(v, fallback) {
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isNaN(n) ? fallback : n;
  }

  function str(v, max) {
    return typeof v === 'string' ? v.slice(0, max) : '';
  }

  function timeOf(v) {
    if (typeof v !== 'string' || !v) return 0;
    var t = Date.parse(v);
    return isNaN(t) ? 0 : t;
  }

  /* 备份里的「数据时间」：新备份直读 dataUpdatedAt，老备份退化为 exportedAt 或记录时间最大值 */
  function dataTimeOf(payload) {
    if (!isObj(payload)) return '';
    var direct = [payload.dataUpdatedAt, payload.exportedAt];
    for (var i = 0; i < direct.length; i += 1) {
      var t = timeOf(direct[i]);
      if (t) return new Date(t).toISOString();
    }
    var max = 0;
    function scan(list, pick) {
      if (!Array.isArray(list)) return;
      list.forEach(function (item) {
        var hit = timeOf(pick(item || {}));
        if (hit > max) max = hit;
      });
    }
    scan(payload.plants, function (p) { return p.updatedAt || p.createdAt; });
    scan(payload.locations, function (l) { return l.updatedAt || l.createdAt; });
    scan(payload.cities, function (c) { return c.updatedAt || c.createdAt; });
    scan(payload.cityWeather, function (w) { return w.updatedAt || w.createdAt; });
    scan(payload.dailyEnv, function (e) { return e.updatedAt || e.createdAt; });
    scan(payload.logs, function (l) { return l.createdAt || l.at; });
    return max ? new Date(max).toISOString() : '';
  }

  /* ---------------- 体积估算 ---------------- */

  function estimate() {
    return Promise.all([
      global.PJDB.dumpAll(),
      global.PJDB.pendingPhotoStats().catch(function () { return { count: 0, total: 0, bytes: 0 }; }),
      global.PJDB.getPhotoUpdatedAt().catch(function () { return ''; }),
      global.PJDB.getPhotoExportedAt().catch(function () { return ''; }),
      global.PJDB.getMeta('sortDefaults').catch(function () { return null; })
    ]).then(function (all) {
      var data = all[0];
      var pending = all[1] || { count: 0, total: 0, bytes: 0 };
      var sortDefaults = fullSortDefaults(all[4]);
      // 同一份文件可能被多张引用共用，体积只算一次
      var bytes = 0;
      var files = 0;
      var seenHash = {};
      data.photos.forEach(function (p) {
        var key = p.blobHash || ('id:' + p.id);
        if (seenHash[key]) return;
        seenHash[key] = true;
        files += 1;
        bytes += (p.blob && p.blob.size ? p.blob.size : 0) + (p.thumbBlob && p.thumbBlob.size ? p.thumbBlob.size : 0);
      });
      var textBytes = JSON.stringify({
        plants: data.plants,
        locations: data.locations,
        cities: data.cities,
        cityWeather: data.cityWeather,
        dailyEnv: data.dailyEnv,
        logs: data.logs,
        sortDefaults: sortDefaults
      }).length + data.photos.length * 120;
      var withPhoto = Math.round((bytes + textBytes) * 1.37) + textBytes;
      var pendingBytes = Math.round((pending.bytes || 0) * 1.37) + (pending.count || 0) * 120;
      return {
        plants: data.plants.length,
        locations: data.locations.length,
        cities: (data.cities || []).length,
        cityWeather: (data.cityWeather || []).length,
        dailyEnv: (data.dailyEnv || []).length,
        logs: data.logs.length,
        photos: data.photos.length,
        photoFiles: files,
        photoBytes: bytes,
        withPhotoBytes: withPhoto,
        withoutPhotoBytes: textBytes,
        pendingPhotos: pending.count || 0,
        pendingPhotoBytes: pendingBytes,
        photoUpdatedAt: all[2] || '',
        photoExportedAt: all[3] || '',
        sortDefaults: sortDefaults
      };
    });
  }

  /* ---------------- 导出 ---------------- */

  var KIND_LABEL = { full: '全部', data: '数据', photos: '照片', 'photos-all': '照片' };

  // 兼容旧调用：true/false ↔ full/data
  function normalizeKind(kind) {
    if (kind === true) return 'full';
    if (kind === false) return 'data';
    if (kind === 'data' || kind === 'photos' || kind === 'photos-all' || kind === 'full') return kind;
    return 'full';
  }

  /* kind: 'data' 数据包（非照片全部数据+默认排序） | 'photos' 增量照片包（仅未导出的新增照片） | 'photos-all' 全部照片包 | 'full' 全量 */
  function buildBackup(kind, onProgress) {
    var mode = normalizeKind(kind);
    var photoOnly = mode === 'photos' || mode === 'photos-all';
    var needData = !photoOnly;
    var needPhotos = mode !== 'data' && global.PJDB.canPhotos();

    return Promise.all([
      global.PJDB.dumpAll(),
      needData ? global.PJDB.getDataUpdatedAt() : Promise.resolve(''),
      global.PJDB.getMeta('sortDefaults'),
      needPhotos ? global.PJDB.listPendingPhotos() : Promise.resolve([]),
      needPhotos ? global.PJDB.listPhotos() : Promise.resolve([]),
      needPhotos ? global.PJDB.getPhotoUpdatedAt() : Promise.resolve(''),
      needData ? global.PJDB.getMeta('sortDefaultsUpdatedAt').catch(function () { return ''; }) : Promise.resolve('')
    ]).then(function (all) {
      var data = all[0];
      var pendingPhotos = all[3] || [];
      var allPhotos = all[4] || [];
      // 照片包只装没导出过的；全量包装全部
      var photosToPack = mode === 'photos' ? pendingPhotos : (needPhotos ? allPhotos : []);

      var payload = {
        app: APP_ID,
        schema: SCHEMA,
        kind: photoOnly ? 'photos' : mode,
        scope: mode,
        scopeLabel: SCOPE_LABEL[mode] || '',
        includesSortDefaults: needData,
        exportedAt: new Date().toISOString(),
        dataUpdatedAt: needData ? (all[1] || '') : '',
        photoUpdatedAt: needPhotos ? (all[5] || '') : '',
        incremental: mode === 'photos',
        sortDefaults: needData ? fullSortDefaults(all[2]) : undefined,
        sortDefaultsUpdatedAt: needData ? (all[6] || '') : '',
        counts: {
          plants: needData ? data.plants.length : 0,
          locations: needData ? data.locations.length : 0,
          cities: needData ? (data.cities || []).length : 0,
          cityWeather: needData ? (data.cityWeather || []).length : 0,
          dailyEnv: needData ? (data.dailyEnv || []).length : 0,
          logs: needData ? data.logs.length : 0,
          photos: photosToPack.length
        },
        plants: needData ? data.plants : [],
        // 导出的地点显式携带 isDefault（默认地点），未设置过的补 false
        locations: needData ? data.locations.map(function (l) {
          var o = {};
          for (var k in l) { if (Object.prototype.hasOwnProperty.call(l, k)) o[k] = l[k]; }
          o.isDefault = !!l.isDefault;
          return o;
        }) : [],
        cities: needData ? (data.cities || []) : [],
        cityWeather: needData ? (data.cityWeather || []) : [],
        dailyEnv: needData ? (data.dailyEnv || []) : [],
        logs: needData ? data.logs : [],
        photos: []
      };

      if (!needPhotos || !photosToPack.length) {
        payload.photos = [];
        payload.photoBlobs = [];
        return payload;
      }

      // 同一个文件可能被多张照片共用：按 blobHash 只序列化一次
      var missingPhotos = [];
      var fileEntries = [];
      var fileKeys = {};
      photosToPack.forEach(function (p) {
        var key = p.blobHash || ('id:' + p.id);
        if (fileKeys[key]) return;
        fileKeys[key] = true;
        fileEntries.push({ key: key, photo: p });
      });
      var hashByKey = {};
      var total = fileEntries.length;
      var index = 0;
      payload.photoBlobs = [];

      function finishRefs() {
        payload.photos = photosToPack.map(function (p) {
          var key = p.blobHash || ('id:' + p.id);
          return {
            id: p.id,
            plantId: p.plantId,
            plantIds: Array.isArray(p.plantIds) && p.plantIds.length
              ? p.plantIds.slice()
              : (p.plantId ? [p.plantId] : []),
            takenAt: p.takenAt,
            mime: p.mime || 'image/jpeg',
            w: p.w || 0,
            h: p.h || 0,
            note: p.note || '',
            blobHash: p.blobHash || hashByKey[key] || '',
            exportedAt: p.exportedAt || '',
            createdAt: p.createdAt || ''
          };
        });
        payload.missingPhotos = missingPhotos;
        return payload;
      }

      function step() {
        if (index >= total) return Promise.resolve(finishRefs());
        var slice = fileEntries.slice(index, index + CHUNK);
        return Promise.all(slice.map(function (entry) {
          var p = entry.photo;
          var hashPromise = p.blobHash ? Promise.resolve(p.blobHash) : global.PJPhoto.hashKey(p.blob);
          return hashPromise.then(function (hash) {
            // 引用存在但文件本体已丢失：不写出空 data 的假文件，记录到 missingPhotos 供界面提示
            if (!p.blob || !p.blob.size) {
              missingPhotos.push({
                id: p.id, note: p.note || '', takenAt: p.takenAt || '', blobHash: hash || p.blobHash || ''
              });
              return null;
            }
            hashByKey[entry.key] = hash;
            return Promise.all([
              global.PJPhoto.blobToBase64(p.blob),
              p.thumbBlob ? global.PJPhoto.blobToBase64(p.thumbBlob) : Promise.resolve('')
            ]).then(function (res) {
              return {
                hash: hash,
                mime: p.mime || 'image/jpeg',
                w: p.w || 0,
                h: p.h || 0,
                createdAt: p.createdAt || '',
                data: res[0],
                thumb: res[1] || res[0]
              };
            });
          });
        })).then(function (items) {
          payload.photoBlobs = payload.photoBlobs.concat(items.filter(Boolean));
          index += CHUNK;
          if (onProgress) onProgress(Math.min(index, total), total);
          return yieldToMain().then(step);
        });
      }

      return step();
    });
  }

  function download(payload, filename) {
    var text = JSON.stringify(payload);
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename || ('养植物记录_导出_' + stamp() + '.json');
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
    return blob.size;
  }

  function writeToDir(dirHandle, payload, filename) {
    return dirHandle.queryPermission({ mode: 'readwrite' }).then(function (perm) {
      if (perm === 'granted') return dirHandle;
      if (perm === 'prompt') {
        return dirHandle.requestPermission({ mode: 'readwrite' }).then(function (p) {
          if (p !== 'granted') throw new Error('目录权限未授予');
          return dirHandle;
        });
      }
      throw new Error('目录权限不可用');
    }).then(function (dir) {
      return dir.getFileHandle(filename, { create: true });
    }).then(function (fh) {
      return fh.createWritable();
    }).then(function (writable) {
      var text = JSON.stringify(payload);
      return writable.write(text).then(function () { return writable.close(); }).then(function () {
        return new Blob([text]).size;
      });
    });
  }

  // 照片包写出成功后打「已导出」标记；失败不影响已下载文件，下次最多再导一次
  function markExported(payload) {
    if (!payload || !payload.photos || !payload.photos.length) return Promise.resolve(null);
    var ids = payload.photos.map(function (p) { return p.id; });
    return global.PJDB.markPhotosExported(ids, payload.exportedAt).catch(function (err) {
      console.warn('[PJBackup] 标记已导出失败', err);
      return 0;
    }).then(function () {
      return global.PJDB.setPhotoExportedAt(payload.exportedAt);
    }).catch(function () { return null; });
  }

  function exportBackup(kind, onProgress, dirHandle) {
    var mode = normalizeKind(kind);
    return buildBackup(mode, onProgress).then(function (payload) {
      if ((mode === 'photos' || mode === 'photos-all') && !payload.photos.length) {
        return { empty: true, kind: mode, counts: payload.counts };
      }

      var filename = '养植物记录_' + (KIND_LABEL[mode] || '全部') + '_' + stamp() + '.json';
      var pack = {
        counts: payload.counts,
        dataUpdatedAt: payload.dataUpdatedAt,
        photoUpdatedAt: payload.photoUpdatedAt,
        kind: mode,
        scope: payload.scope,
        scopeLabel: payload.scopeLabel,
        includesSortDefaults: payload.includesSortDefaults,
        sortDefaults: payload.sortDefaults || null,
        photoCount: payload.photos.length
      };

      function finish(res) {
        var jobs = Promise.resolve(res);
        // 数据包 / 完整备份成功落盘后记录「上次导出数据」；照片包不算
        if (mode === 'data' || mode === 'full') {
          jobs = jobs.then(function () {
            return global.PJDB.setDataExportedAt(payload.dataUpdatedAt || payload.exportedAt)
              .catch(function () { return null; });
          }).then(function () { return res; });
        }
        if (!payload.photos.length) return jobs;
        return jobs.then(function () {
          return markExported(payload);
        }).then(function () { return res; });
      }

      if (dirHandle && typeof dirHandle.getFileHandle === 'function') {
        return writeToDir(dirHandle, payload, filename).then(function (size) {
          pack.size = size;
          pack.target = 'dir';
          pack.filename = filename;
          return finish(pack);
        }).catch(function (err) {
          // 授权失效或写入失败时回退到浏览器下载，保证导出不中断
          console.warn('[PJBackup] 写入固定目录失败，回退下载', err);
          pack.size = download(payload, filename);
          pack.target = 'download';
          pack.filename = filename;
          pack.fallback = err.message || String(err);
          return finish(pack);
        });
      }

      pack.size = download(payload, filename);
      pack.target = 'download';
      pack.filename = filename;
      return finish(pack);
    });
  }

  /* ---------------- 导入 ---------------- */

  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(reader.error || new Error('文件读取失败')); };
      reader.readAsText(file);
    });
  }

  function validate(payload) {
    if (!isObj(payload)) throw new Error('文件内容不是有效的 JSON 对象');
    if (payload.app && payload.app !== APP_ID) {
      throw new Error('这不是植物手账的备份文件');
    }
    if (payload.schema && num(payload.schema, 0) > SCHEMA) {
      throw new Error('备份文件版本（schema ' + payload.schema + '）高于当前页面支持的版本');
    }
    var hasData = Array.isArray(payload.plants) || Array.isArray(payload.logs);
    var hasPhotos = Array.isArray(payload.photos) && payload.photos.length > 0;
    if (!hasData && !hasPhotos) {
      throw new Error('备份里没有找到植物、记录或照片数据');
    }
    return true;
  }

  function normalizeLocation(raw, nowIso) {
    if (!isObj(raw)) return null;
    var name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) return null;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : global.PJDB.uid('loc'),
      name: name.slice(0, 30),
      orientation: str(raw.orientation, 20),
      ventilation: str(raw.ventilation, 20),
      cityId: typeof raw.cityId === 'string' ? raw.cityId : '',
      note: str(raw.note, 200),
      isDefault: !!raw.isDefault,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso
    };
  }

  function normalizeCity(raw, nowIso) {
    if (!isObj(raw)) return null;
    var name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) return null;
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : global.PJDB.uid('city'),
      name: name.slice(0, 40),
      province: str(raw.province, 40),
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso
    };
  }

  function normalizeCityWeather(raw, cityIds, nowIso) {
    if (!isObj(raw)) return null;
    var cityId = typeof raw.cityId === 'string' ? raw.cityId : '';
    if (!cityId || !cityIds[cityId]) return null;
    var day = typeof raw.day === 'string' ? raw.day : '';
    if (!DAY_RE.test(day)) return null;
    var high = num(raw.high, null);
    var low = num(raw.low, null);
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : global.PJDB.uid('cw'),
      cityId: cityId,
      cityDay: cityId + '|' + day,
      day: day,
      high: high,
      low: low,
      weather: str(raw.weather, 20),
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso
    };
  }

  // 默认排序偏好清洗：只保留 plant / location 两个字符串键
  function cleanSortDefaults(raw) {
    if (!isObj(raw)) return null;
    var out = {};
    if (typeof raw.plant === 'string' && raw.plant) out.plant = raw.plant.slice(0, 30);
    if (typeof raw.location === 'string' && raw.location) out.location = raw.location.slice(0, 30);
    return (out.plant || out.location) ? out : null;
  }

  // 导出/恢复时补齐两键，避免部分缺失导致另一侧回退不一致
  function fullSortDefaults(raw) {
    var c = cleanSortDefaults(raw) || {};
    return {
      plant: c.plant || 'name',
      location: c.location || 'name'
    };
  }

  var SCOPE_LABEL = {
    data: '非照片全部数据（含默认排序），不含照片',
    photos: '仅未导出的新增照片，不含文字数据与默认排序',
    full: '非照片全部数据（含默认排序）与全部照片',
    'photos-all': '全部照片，不含文字数据与默认排序'
  };

  // 养护周期规则清洗：天数 0–365、温度 -20–60、最短 ≤ 最长、最多 6 档
  function cleanRule(raw) {
    if (!isObj(raw)) return null;
    function cleanRange(obj) {
      var min = num(obj.minDays, NaN);
      var max = num(obj.maxDays, NaN);
      var hasMin = !isNaN(min);
      var hasMax = !isNaN(max);
      if (!hasMin && !hasMax) return null;
      if (!hasMin) min = max;
      if (!hasMax) max = min;
      min = Math.max(0, Math.min(365, min));
      max = Math.max(0, Math.min(365, max));
      if (min > max) {
        var swap = min;
        min = max;
        max = swap;
      }
      return { minDays: min, maxDays: max };
    }

    var out = {};
    var base = cleanRange(raw);
    if (base) {
      out.minDays = base.minDays;
      out.maxDays = base.maxDays;
    }
    var bands = [];
    if (Array.isArray(raw.bands)) {
      raw.bands.forEach(function (b) {
        if (bands.length >= 6 || !isObj(b)) return;
        var range = cleanRange(b);
        if (!range) return;
        var band = { minDays: range.minDays, maxDays: range.maxDays };
        var tMin = num(b.tempMin, NaN);
        var tMax = num(b.tempMax, NaN);
        if (!isNaN(tMin)) band.tempMin = Math.max(-20, Math.min(60, tMin));
        if (!isNaN(tMax)) band.tempMax = Math.max(-20, Math.min(60, tMax));
        if (band.tempMin !== undefined && band.tempMax !== undefined && band.tempMin >= band.tempMax) return;
        bands.push(band);
      });
    }
    out.bands = bands;
    if (out.minDays === undefined && out.maxDays === undefined && !bands.length) return null;
    return out;
  }

  /* 光照需求：强度沿用地点环境六档；旧备份的四个中文档位自动映射 */
  var LIGHT_FALLBACK = { '全日照': 'direct', '明亮散射光': 'diffuse', '半阴': 'curtain', '耐阴': 'shade' };
  var LIGHT_KEYS = ['direct', 'glass', 'curtain', 'diffuse', 'shade', 'none'];

  function cleanLight(value) {
    if (typeof value !== 'string') return '';
    var raw = value.trim();
    if (!raw) return '';
    var stats = global.PJStats;
    if (stats && typeof stats.normalizeLight === 'function') return stats.normalizeLight(raw);
    if (LIGHT_KEYS.indexOf(raw) >= 0) return raw;
    return LIGHT_FALLBACK[raw] || '';
  }

  function cleanHours(value) {
    if (value === null || value === undefined || value === '') return null;
    var n = num(value, null);
    if (n === null || n < 0 || n > 24) return null;
    return Math.round(n * 10) / 10;
  }

  function normalizePlant(raw, nowIso) {
    if (!isObj(raw)) return null;
    var name = typeof raw.name === 'string' ? raw.name.trim() : '';
    if (!name) return null;

    var lightMin = cleanHours(raw.lightHoursMin);
    var lightMax = cleanHours(raw.lightHoursMax);
    if (lightMin !== null && lightMax !== null && lightMin > lightMax) {
      var swap = lightMin;
      lightMin = lightMax;
      lightMax = swap;
    }

    // 温度舒适区间（绿灯）与红灯界限：缺省按 5–25℃ / 0–30℃；旧数据/旧备份自动补齐
    var tempMin = num(raw.tempComfortMin, null);
    var tempMax = num(raw.tempComfortMax, null);
    if (tempMin === null || tempMin < -20 || tempMin > 60) tempMin = 5;
    if (tempMax === null || tempMax < -20 || tempMax > 60) tempMax = 25;
    if (tempMin > tempMax) {
      var ts = tempMin;
      tempMin = tempMax;
      tempMax = ts;
    }
    if (tempMin === tempMax) { tempMin = 5; tempMax = 25; }
    var tempAlarmLow = num(raw.tempAlarmLow, null);
    var tempAlarmHigh = num(raw.tempAlarmHigh, null);
    if (tempAlarmLow === null || tempAlarmLow < -30 || tempAlarmLow > 60 || tempAlarmLow >= tempMin) {
      tempAlarmLow = Math.round((tempMin - 5) * 10) / 10;
    }
    if (tempAlarmHigh === null || tempAlarmHigh < -30 || tempAlarmHigh > 60 || tempAlarmHigh <= tempMax) {
      tempAlarmHigh = Math.round((tempMax + 5) * 10) / 10;
    }

    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : global.PJDB.uid('plant'),
      name: name.slice(0, 40),
      species: str(raw.species, 60),
      locationId: typeof raw.locationId === 'string' ? raw.locationId : '',
      location: str(raw.location, 30),
      light: cleanLight(raw.light),
      lightHoursMin: lightMin,
      lightHoursMax: lightMax,
      pottedAt: typeof raw.pottedAt === 'string' ? raw.pottedAt : '',
      soilGrain: (function () {
        var n = num(raw.soilGrain, null);
        return n === null || n < 0 || n > 100 ? null : n;
      })(),
      ventilationNeed: ['通风良好', '一般', '耐闷'].indexOf(raw.ventilationNeed) >= 0 ? raw.ventilationNeed : '',
      ventilationNote: str(raw.ventilationNote, 100),
      tempComfortMin: tempMin,
      tempComfortMax: tempMax,
      tempAlarmLow: tempAlarmLow,
      tempAlarmHigh: tempAlarmHigh,
      coverPhotoId: typeof raw.coverPhotoId === 'string' ? raw.coverPhotoId : '',
      note: str(raw.note, 200),
      waterRule: cleanRule(raw.waterRule),
      fertRule: cleanRule(raw.fertRule),
      archived: !!raw.archived,
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso
    };
  }

  function normalizeLog(raw, plantIds, locIds, nowIso) {
    if (!isObj(raw)) return null;
    if (!raw.plantId || !plantIds[raw.plantId]) return null;
    if (TYPES.indexOf(raw.type) < 0) return null;
    var at = typeof raw.at === 'string' ? raw.at : '';
    if (!at || isNaN(new Date(at).getTime())) return null;
    var locationId = typeof raw.locationId === 'string' ? raw.locationId : '';
    if (locationId && !locIds[locationId]) locationId = '';
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : global.PJDB.uid('log'),
      plantId: raw.plantId,
      type: raw.type,
      at: at,
      value: raw.value === '' || raw.value === null || raw.value === undefined ? null : num(raw.value, null),
      note: str(raw.note, 200),
      photoId: typeof raw.photoId === 'string' ? raw.photoId : '',
      locationId: locationId,
      sourceId: typeof raw.sourceId === 'string' ? raw.sourceId : '',
      refPlantId: typeof raw.refPlantId === 'string' ? raw.refPlantId : '',
      refPlantName: typeof raw.refPlantName === 'string' ? raw.refPlantName.slice(0, 40) : '',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso
    };
  }

  function normalizeSegments(raw, keepLevel) {
    if (!Array.isArray(raw)) return [];
    var out = [];
    raw.forEach(function (seg) {
      if (!isObj(seg)) return;
      var start = typeof seg.start === 'string' ? seg.start : '';
      var end = typeof seg.end === 'string' ? seg.end : '';
      if (!TIME_RE.test(start) || !TIME_RE.test(end) || start === end) return;
      var item = { start: start, end: end };
      if (keepLevel) {
        item.level = typeof seg.level === 'string' && SUN_LEVELS.indexOf(seg.level) >= 0 ? seg.level : '';
      }
      out.push(item);
    });
    return out.slice(0, 6);
  }

  function normalizeDailyEnv(raw, locIds, nowIso) {
    if (!isObj(raw)) return null;
    if (!raw.locationId || !locIds[raw.locationId]) return null;
    var day = typeof raw.day === 'string' ? raw.day : '';
    if (!DAY_RE.test(day)) return null;
    var level = typeof raw.sunLevel === 'string' && SUN_LEVELS.indexOf(raw.sunLevel) >= 0 ? raw.sunLevel : '';
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id : global.PJDB.uid('env'),
      locationId: raw.locationId,
      locationDay: raw.locationId + '|' + day,
      day: day,
      tempHigh: raw.tempHigh === null || raw.tempHigh === undefined || raw.tempHigh === '' ? null : num(raw.tempHigh, null),
      tempLow: raw.tempLow === null || raw.tempLow === undefined || raw.tempLow === '' ? null : num(raw.tempLow, null),
      sunSegments: normalizeSegments(raw.sunSegments, true),
      sunLevel: level,
      growSegments: normalizeSegments(raw.growSegments, false),
      note: str(raw.note, 200),
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : nowIso,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : nowIso
    };
  }

  /* 照片引用：plantIds 里只保留本机存在的植物；新格式只带 blobHash，老格式带内联 base64 */
  function normalizePhoto(raw, plantIds) {
    if (!isObj(raw)) return null;
    if (!global.PJDB.canPhotos()) return 'NO_SUPPORT';

    var ids = Array.isArray(raw.plantIds) ? raw.plantIds.filter(function (id) {
      return typeof id === 'string' && plantIds[id];
    }) : [];
    if (!ids.length && raw.plantId && plantIds[raw.plantId]) ids = [raw.plantId];
    if (!ids.length) return null;

    var mime = typeof raw.mime === 'string' ? raw.mime : 'image/jpeg';
    var base = {
      id: typeof raw.id === 'string' && raw.id ? raw.id : global.PJDB.uid('photo'),
      plantId: (raw.plantId && plantIds[raw.plantId]) ? raw.plantId : ids[0],
      plantIds: ids,
      takenAt: typeof raw.takenAt === 'string' ? raw.takenAt : new Date().toISOString(),
      mime: mime,
      w: num(raw.w, 0),
      h: num(raw.h, 0),
      note: str(raw.note, 60),
      blobHash: typeof raw.blobHash === 'string' ? raw.blobHash : '',
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : '',
      createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : ''
    };

    if (base.blobHash) return base;   // 新格式：文件在 photoBlobs 里
    if (!raw.data || typeof raw.data !== 'string') return null;

    try {
      var blob = global.PJPhoto.base64ToBlob(raw.data, mime);
      var thumbBlob = raw.thumb && typeof raw.thumb === 'string'
        ? global.PJPhoto.base64ToBlob(raw.thumb, mime)
        : blob;
      base.blob = blob;
      base.thumbBlob = thumbBlob;
      return base;
    } catch (err) {
      return null;
    }
  }

  /* 包里的照片文件（新格式）：解码成可写库的记录 */
  function normalizePhotoBlob(raw) {
    if (!isObj(raw)) return null;
    var hash = typeof raw.hash === 'string' ? raw.hash : '';
    if (!hash || !raw.data || typeof raw.data !== 'string') return null;
    var mime = typeof raw.mime === 'string' ? raw.mime : 'image/jpeg';
    try {
      var blob = global.PJPhoto.base64ToBlob(raw.data, mime);
      var thumbBlob = raw.thumb && typeof raw.thumb === 'string'
        ? global.PJPhoto.base64ToBlob(raw.thumb, mime)
        : blob;
      return {
        hash: hash,
        mime: mime,
        w: num(raw.w, 0),
        h: num(raw.h, 0),
        blob: blob,
        thumbBlob: thumbBlob,
        createdAt: typeof raw.createdAt === 'string' && raw.createdAt ? raw.createdAt : new Date().toISOString()
      };
    } catch (err) {
      return null;
    }
  }

  function importBackup(payload, mode, onProgress, opts) {
    validate(payload);
    var options = opts || {};
    var kind = payload.kind || 'full';
    var withData = options.withData !== false && kind !== 'photos';
    var withPhotos = options.withPhotos !== false &&
      Array.isArray(payload.photos) && payload.photos.length > 0;
    var nowIso = new Date().toISOString();
    var overwrite = mode === 'overwrite';
    // schema 1 的老备份只有位置文字，需要据此补建地点；schema 2 起以 locationId 为准
    var legacy = num(payload.schema, 1) < 2;
    var summary = {
      mode: mode,
      kind: kind,
      withData: withData,
      withPhotos: withPhotos,
      plants: 0,
      locations: 0,
      createdLocations: 0,
      cities: 0,
      cityWeather: 0,
      skippedCities: 0,
      skippedCityWeather: 0,
      dailyEnv: 0,
      logs: 0,
      photos: 0,
      photosAdded: 0,
      photosRepaired: 0,
      photosSkipped: 0,
      skippedPlants: 0,
      skippedLocations: 0,
      skippedEnv: 0,
      skippedLogs: 0,
      skippedPhotos: 0,
      duplicated: 0,
      photoUnsupported: false,
      sortDefaults: null,
      sortDefaultsRestored: false
    };

    // 只导入照片时不解析、也不写入任何文字数据
    var src = withData ? payload : { plants: [], locations: [], cities: [], cityWeather: [], dailyEnv: [], logs: [] };

    var existing = (overwrite && withData)
      ? Promise.resolve({ plants: [], locations: [], cities: [], cityWeather: [], dailyEnv: [], logs: [], photos: [] })
      : global.PJDB.dumpAll();

    // 合并模式要用「写入前」的本机数据时间比较，先读出来
    var localTime = '';
    var localTimeReady = (overwrite || !withData) ? Promise.resolve('') : global.PJDB.getDataUpdatedAt().then(function (v) {
      localTime = v;
      return v;
    });

    return existing.then(function (cur) {
      var locById = {};
      var locByName = {};
      var plantIds = {};
      var cityById = {};
      var cityIds = {};

      (cur.cities || []).forEach(function (c) {
        cityById[c.id] = c;
        cityIds[c.id] = true;
      });

      (cur.locations || []).forEach(function (l) {
        locById[l.id] = l;
        if (l.name && !locByName[l.name]) locByName[l.name] = l;
      });
      (cur.plants || []).forEach(function (p) { plantIds[p.id] = true; });

      var locations = [];
      var plants = [];
      var cities = [];
      var cityWeather = [];
      var dailyEnv = [];
      var logs = [];
      var photos = [];

      // 导入后写回的「数据时间」，后面记录「已导出」时复用
      var importDataTime = '';

      // 1) 城市实体
      (src.cities || []).forEach(function (raw) {
        var c = normalizeCity(raw, nowIso);
        if (!c) { summary.skippedCities += 1; return; }
        if (cityById[c.id]) summary.duplicated += 1;
        cityById[c.id] = c;
        cityIds[c.id] = true;
        cities.push(c);
      });

      // 2) 地点实体
      (src.locations || []).forEach(function (raw) {
        var loc = normalizeLocation(raw, nowIso);
        if (!loc) { summary.skippedLocations += 1; return; }
        if (locById[loc.id]) summary.duplicated += 1;
        locById[loc.id] = loc;
        if (!locByName[loc.name]) locByName[loc.name] = loc;
        locations.push(loc);
      });

      // 2) 植物：解析地点引用；只有文字的老备份顺手建地点
      (src.plants || []).forEach(function (raw) {
        var p = normalizePlant(raw, nowIso);
        if (!p) { summary.skippedPlants += 1; return; }

        var name = p.location;
        var loc = (p.locationId && locById[p.locationId]) || (legacy && name ? locByName[name] : null);
        if (!loc && legacy && name) {
          loc = {
            id: global.PJDB.uid('loc'),
            name: name,
            orientation: '',
            ventilation: '',
            note: '',
            createdAt: nowIso,
            updatedAt: nowIso
          };
          locById[loc.id] = loc;
          locByName[name] = loc;
          locations.push(loc);
          summary.createdLocations += 1;
        }
        p.locationId = loc ? loc.id : '';
        p.location = loc ? loc.name : p.location;

        if (plantIds[p.id]) summary.duplicated += 1;
        plantIds[p.id] = true;
        plants.push(p);
      });

      // 3) 城市天气（同城市同天唯一；合并时沿用本机 id 并覆盖内容）
      var cityWeatherByKey = {};
      if (!overwrite) {
        (cur.cityWeather || []).forEach(function (w) {
          cityWeatherByKey[w.cityDay || (w.cityId + '|' + w.day)] = w;
        });
      }
      var seenCityWeather = {};
      (src.cityWeather || []).forEach(function (raw) {
        var w = normalizeCityWeather(raw, cityIds, nowIso);
        if (!w) { summary.skippedCityWeather += 1; return; }
        if (seenCityWeather[w.cityDay]) { summary.duplicated += 1; return; }
        seenCityWeather[w.cityDay] = true;
        var exist = cityWeatherByKey[w.cityDay];
        if (exist && !overwrite) {
          w.id = exist.id;
          w.createdAt = exist.createdAt || w.createdAt;
        }
        cityWeather.push(w);
      });

      // 4) 每日环境（同地点同天唯一；合并时沿用本机 id 并覆盖内容）
      var envByKey = {};
      if (!overwrite) {
        (cur.dailyEnv || []).forEach(function (e) {
          envByKey[e.locationId + '|' + e.day] = e;
        });
      }
      var seenEnv = {};
      (src.dailyEnv || []).forEach(function (raw) {
        var e = normalizeDailyEnv(raw, locById, nowIso);
        if (!e) { summary.skippedEnv += 1; return; }
        if (seenEnv[e.locationDay]) { summary.duplicated += 1; return; }
        seenEnv[e.locationDay] = true;
        var exist = envByKey[e.locationDay];
        if (exist && !overwrite) {
          e.id = exist.id;
          e.createdAt = exist.createdAt || e.createdAt;
        }
        dailyEnv.push(e);
      });

      // 4) 记录
      (src.logs || []).forEach(function (raw) {
        var l = normalizeLog(raw, plantIds, locById, nowIso);
        if (!l) { summary.skippedLogs += 1; return; }
        logs.push(l);
      });

      // 5) 照片：文件（photoBlobs）先写，引用后写；只补不删；导入的照片标记为已导出
      var localPhotoById = {};
      (cur.photos || []).forEach(function (p) { if (p && p.id) localPhotoById[p.id] = p; });
      var backupHashes = {};
      (payload.photoBlobs || []).forEach(function (b) { if (b && b.hash) backupHashes[b.hash] = true; });
      var photoFiles = [];
      if (withPhotos) {
        (payload.photoBlobs || []).forEach(function (raw) {
          var f = normalizePhotoBlob(raw);
          if (!f) { summary.skippedPhotos += 1; return; }
          photoFiles.push(f);
        });

        (payload.photos || []).forEach(function (raw) {
          var p = normalizePhoto(raw, plantIds);
          if (p === 'NO_SUPPORT') { summary.photoUnsupported = true; return; }
          if (!p) { summary.skippedPhotos += 1; return; }
          var localPhoto = localPhotoById[p.id];
          if (localPhoto) {
            // 本地引用还在但文件缺失时，允许用备份中的有效哈希修复这条引用
            if (withPhotos && localPhoto.blobMissing &&
              ((p.blobHash && backupHashes[p.blobHash]) || p.blob)) {
              photos.push(p);
              summary.photosRepaired += 1;
            } else {
              summary.photosSkipped += 1;
            }
            return;
          }
          if (!p.exportedAt) p.exportedAt = nowIso;
          if (!p.createdAt) p.createdAt = nowIso;
          photos.push(p);
        });
      }

      summary.plants = plants.length;
      summary.locations = locations.length;
      summary.cities = cities.length;
      summary.cityWeather = cityWeather.length;
      summary.dailyEnv = dailyEnv.length;
      summary.logs = logs.length;
      summary.photos = photos.length;
      summary.photosAdded = photos.length;
      summary.photoFiles = photoFiles.length;

      if (onProgress) onProgress(0, 1);

      var writeData = function () {
        if (!withData) return Promise.resolve(null);
        // 数据包覆盖只替换文字数据，照片库保持不动
        return overwrite
          ? global.PJDB.replaceData({
            plants: plants, locations: locations, cities: cities, cityWeather: cityWeather,
            dailyEnv: dailyEnv, logs: logs
          })
          : global.PJDB.mergeAll({
            plants: plants, locations: locations, cities: cities, cityWeather: cityWeather,
            dailyEnv: dailyEnv, logs: logs
          });
      };

      return localTimeReady.then(writeData).then(function () {
        // 文件先落库（同哈希复用），引用随后才找得到它
        if (!withPhotos || !photoFiles.length) return null;
        var chain = Promise.resolve();
        photoFiles.forEach(function (f) {
          chain = chain.then(function () { return global.PJDB.savePhotoBlob(f); });
        });
        return chain;
      }).then(function () {
        // 照片最后写：保证 plantId 引用已经落库，且只补不删
        if (!withPhotos || !photos.length) return null;
        return global.PJDB.mergePhotos(photos);
      }).then(function () {
        if (!withData) return null;
        // 导入已按上方规则解析好地点引用，这里只落迁移标记，
        // 避免下次启动把「未分配但残留文字」的植物又变回地点
        return global.PJDB.setMeta('locMigrated', true).catch(function () { return null; });
      }).then(function () {
        if (!withData) return null;
        // 数据时间回写：覆盖后内容等价于备份；合并只增不减，取本机与备份中较新的
        var backupTime = dataTimeOf(payload);
        var target = overwrite
          ? backupTime
          : (timeOf(localTime) > timeOf(backupTime) ? localTime : backupTime);
        if (!target) return null;
        importDataTime = target;
        return global.PJDB.setDataUpdatedAt(target).catch(function () { return null; });
      }).then(function () {
        // 导入的数据包本身就是一份导出过的快照：把「上次导出数据」对齐到导入后的数据时间，
        // 换台电脑导入后不会再被提示「有新的改动，建议重新导出」。
        // 只有合并了一份比本机更旧的包时才不记（本机有比包更新的改动，确实该再导出）。
        if (!withData) return null;
        var backupTime = dataTimeOf(payload);
        if (!overwrite && timeOf(backupTime) < timeOf(localTime)) return null;
        return global.PJDB.setDataExportedAt(importDataTime || nowIso).catch(function () { return null; });
      }).then(function () {
        if (!withData) return null;
        // 默认排序偏好随数据包迁移；老备份没有该字段时保留本机设置；部分缺失的键与本机现有设置合并，不丢另一侧
        var prefs = cleanSortDefaults(payload.sortDefaults);
        if (!prefs) return null;
        return global.PJDB.getMeta('sortDefaults').then(function (localPrefs) {
          var merged = fullSortDefaults(payload.sortDefaults);
          if (localPrefs && typeof localPrefs.plant === 'string' && localPrefs.plant && !prefs.plant) merged.plant = localPrefs.plant;
          if (localPrefs && typeof localPrefs.location === 'string' && localPrefs.location && !prefs.location) merged.location = localPrefs.location;
          var sortStamp = (typeof payload.sortDefaultsUpdatedAt === 'string' && timeOf(payload.sortDefaultsUpdatedAt))
            ? payload.sortDefaultsUpdatedAt
            : (payload.dataUpdatedAt || nowIso);
          return global.PJDB.setMeta('sortDefaults', merged)
            .then(function () { return global.PJDB.setMeta('sortDefaultsUpdatedAt', sortStamp); })
            .then(function () {
              summary.sortDefaults = merged;
              summary.sortDefaultsRestored = true;
            })
            .catch(function () { return null; });
        });
      }).then(function () {
        // 导入的照片已在包内，记录一次「已导出」时间，避免立刻又被算作待导出
        if (!withPhotos || !photos.length) return null;
        return global.PJDB.setPhotoExportedAt(payload.exportedAt || nowIso).catch(function () { return null; });
      }).then(function () {
        if (onProgress) onProgress(1, 1);
        return summary;
      });
    });
  }

  global.PJBackup = {
    APP_ID: APP_ID,
    SCHEMA: SCHEMA,
    estimate: estimate,
    dataTimeOf: dataTimeOf,
    buildBackup: buildBackup,
    download: download,
    exportBackup: exportBackup,
    importBackup: importBackup,
    readFile: readFile,
    validate: validate
  };
})(window);
