/* db.js —— 存储层：IndexedDB 首选，localStorage 降级
 *  - 七个 store：plants / locations / dailyEnv / logs / photos / photoBlobs / meta
 *  - photos 只存引用（可属多株植物），文件本体按内容哈希存在 photoBlobs，天然去重
 *  - 统一 Promise 接口，对外暴露 window.PJDB
 *  - 每次写操作 version + 1，供上层做派生数据记忆化
 */
(function (global) {
  'use strict';

  var DB_NAME = 'plant-journal';
  var DB_VERSION = 5;
  var LS_PREFIX = 'pj:';

  var STORES = {
    plants: { keyPath: 'id', indexes: [['archived', 'archived'], ['locationId', 'locationId']] },
    locations: { keyPath: 'id', indexes: [['name', 'name'], ['cityId', 'cityId']] },
    cities: { keyPath: 'id', indexes: [['name', 'name']] },
    cityWeather: {
      keyPath: 'id',
      indexes: [['cityId', 'cityId'], ['day', 'day'], ['cityDay', 'cityDay']]
    },
    dailyEnv: {
      keyPath: 'id',
      indexes: [['locationId', 'locationId'], ['day', 'day'], ['locationDay', 'locationDay']]
    },
    logs: { keyPath: 'id', indexes: [['plantId', 'plantId'], ['at', 'at'], ['type', 'type']] },
    photos: { keyPath: 'id', indexes: [['plantId', 'plantId'], ['takenAt', 'takenAt']] },
    photoBlobs: { keyPath: 'hash', indexes: [['createdAt', 'createdAt']] },
    meta: { keyPath: 'key', indexes: [] }
  };

  var db = null;
  var mode = 'idb';           // 'idb' | 'ls'
  var version = 0;
  var initPromise = null;

  var DATA_UPDATED_KEY = 'dataUpdatedAt';   // meta 里记录数据最后修改时间（UTC ISO）
  var DATA_EXPORTED_KEY = 'dataExportedAt'; // 上次成功导出数据包（或完整备份）的时间
  var dataUpdatedAt = '';                   // 内存缓存，命中后不再读库
  var trackDepth = 0;                       // 嵌套写计数：只在最外层写一次时间

  var PHOTO_UPDATED_KEY = 'photoUpdatedAt'; // 照片集合最后变化时间（新增/删除/导入）
  var PHOTO_EXPORTED_KEY = 'photoExportedAt'; // 上一次成功导出照片包的时间
  var PHOTO_MIGRATED_KEY = 'photoBlobsMigrated'; // 照片拆成「文件 + 引用」的迁移标记
  var photoUpdatedAt = '';                  // 内存缓存

  function bump() { version += 1; }
  function getVersion() { return version; }
  function getMode() { return mode; }
  function canPhotos() { return mode === 'idb'; }

  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function nowIso() { return new Date().toISOString(); }

  /* ---------------- 数据最后修改时间 ---------------- */

  function markDataUpdated() {
    var stamp = nowIso();
    dataUpdatedAt = stamp;
    return API.setMeta(DATA_UPDATED_KEY, stamp).catch(function (err) {
      console.warn('[PJDB] 记录数据修改时间失败：', err && err.message);
      return null;
    });
  }

  function timeOf(v) {
    if (typeof v !== 'string' || !v) return 0;
    var t = Date.parse(v);
    return isNaN(t) ? 0 : t;
  }

  /* 照片集合变化时间：与 dataUpdatedAt 分开记，便于导入时只比对照片 */
  function markPhotosUpdated() {
    var stamp = nowIso();
    photoUpdatedAt = stamp;
    return API.setMeta(PHOTO_UPDATED_KEY, stamp).catch(function (err) {
      console.warn('[PJDB] 记录照片修改时间失败：', err && err.message);
      return null;
    });
  }

  /* ---------------- 照片：文件 + 引用 ---------------- */

  function uniqueIds(list) {
    var seen = {};
    var out = [];
    (list || []).forEach(function (id) {
      if (typeof id !== 'string' || !id || seen[id]) return;
      seen[id] = true;
      out.push(id);
    });
    return out;
  }

  function blobBytes(rec) {
    if (!rec) return 0;
    var a = rec.blob && rec.blob.size ? rec.blob.size : 0;
    var b = rec.thumbBlob && rec.thumbBlob.size ? rec.thumbBlob.size : 0;
    return a + b;
  }

  function hashOfBlob(blob) {
    var ph = global.PJPhoto;
    if (ph && typeof ph.hashKey === 'function') return ph.hashKey(blob);
    return Promise.resolve('');
  }

  /* 引用记录：去掉内联 blob，补 plantIds / createdAt */
  function normalizeRef(photo) {
    var rec = {};
    Object.keys(photo || {}).forEach(function (k) {
      if (k === 'blob' || k === 'thumbBlob') return;
      rec[k] = photo[k];
    });
    var ids = uniqueIds(Array.isArray(photo.plantIds) && photo.plantIds.length
      ? photo.plantIds
      : (photo.plantId ? [photo.plantId] : []));
    if (!ids.length && rec.plantId) ids = [rec.plantId];
    rec.plantIds = ids;
    if (!rec.plantId && ids.length) rec.plantId = ids[0];
    if (!rec.createdAt) rec.createdAt = nowIso();
    return rec;
  }

  function readPhotoBlobs() {
    if (isLs()) return Promise.resolve([]);
    return getAll('photoBlobs').catch(function () { return []; });
  }

  /* 读取时把文件水合回照片对象，渲染层（urlOfPhoto）保持同步 */
  function hydratePhotos(list) {
    if (!list || !list.length) return Promise.resolve([]);
    return readPhotoBlobs().then(function (blobs) {
      var map = {};
      (blobs || []).forEach(function (b) { map[b.hash] = b; });
      return list.map(function (p) {
        var copy = {};
        Object.keys(p).forEach(function (k) { copy[k] = p[k]; });
        copy.plantIds = uniqueIds(Array.isArray(p.plantIds) && p.plantIds.length
          ? p.plantIds
          : (p.plantId ? [p.plantId] : []));
        var file = copy.blobHash ? map[copy.blobHash] : null;
        if (file) {
          copy.blob = file.blob;
          copy.thumbBlob = file.thumbBlob || file.blob;
          if (!copy.w) copy.w = file.w;
          if (!copy.h) copy.h = file.h;
          if (!copy.mime) copy.mime = file.mime;
        } else if (!copy.blob && !copy.thumbBlob) {
          // 引用还在、文件本体缺失：标记出来，避免渲染层静默显示裂图
          copy.blobMissing = true;
          console.warn('[PJ] 照片文件缺失:', {
            id: copy.id, note: copy.note || '', takenAt: copy.takenAt || '', blobHash: copy.blobHash || ''
          });
        }
        return copy;
      });
    }).catch(function () { return list; });
  }

  /* 写入一张带文件的照片：先写文件（同哈希复用），再写引用 */
  function savePhotoWithBlob(photo) {
    if (!photo) return Promise.reject(new Error('缺少照片数据'));
    if (!photo.blob) return API.savePhotoRef(photo);

    return hashOfBlob(photo.blob).then(function (hash) {
      var file = {
        hash: hash,
        mime: photo.mime || 'image/jpeg',
        w: photo.w || 0,
        h: photo.h || 0,
        blob: photo.blob,
        thumbBlob: photo.thumbBlob || photo.blob,
        createdAt: photo.createdAt || nowIso()
      };
      return API.savePhotoBlob(file).then(function () {
        var ref = normalizeRef(photo);
        ref.blobHash = hash;
        return API.savePhotoRef(ref);
      });
    }).then(function (ref) {
      var out = {};
      Object.keys(ref).forEach(function (k) { out[k] = ref[k]; });
      out.blob = photo.blob;
      out.thumbBlob = photo.thumbBlob || photo.blob;
      return out;
    });
  }

  // 老数据没有 meta 时间：按记录里的 updatedAt / createdAt 推断一个最大值（不碰照片 blob）
  function inferDataUpdatedAt() {
    return Promise.all([
      API.listPlants(), API.listLocations(), API.listDailyEnv(), API.listLogs()
    ]).then(function (res) {
      var max = 0;
      function scan(list, pick) {
        (list || []).forEach(function (item) {
          var t = timeOf(pick(item || {}));
          if (t > max) max = t;
        });
      }
      function byUpdated(item) { return item.updatedAt || item.createdAt; }
      scan(res[0], byUpdated);
      scan(res[1], byUpdated);
      scan(res[2], byUpdated);
      scan(res[3], function (item) { return item.createdAt || item.at; });
      if (!max) return '';
      dataUpdatedAt = new Date(max).toISOString();
      return API.setMeta(DATA_UPDATED_KEY, dataUpdatedAt).catch(function () {
        return dataUpdatedAt;
      }).then(function () { return dataUpdatedAt; });
    });
  }

  // 给所有写方法统一打点：写成功后记录数据修改时间，嵌套调用只记最外层
  function trackMutations(names) {
    names.forEach(function (name) {
      var original = API[name];
      if (typeof original !== 'function') return;
      API[name] = function () {
        trackDepth += 1;
        var p;
        try {
          p = original.apply(API, arguments);
        } catch (err) {
          trackDepth -= 1;
          throw err;
        }
        return Promise.resolve(p).then(function (res) {
          trackDepth -= 1;
          if (trackDepth > 0) return res;
          return markDataUpdated().then(function () { return res; });
        }, function (err) {
          trackDepth -= 1;
          throw err;
        });
      };
    });
  }

  /* ---------------- IndexedDB 基础封装 ---------------- */

  function openIdb() {
    return new Promise(function (resolve, reject) {
      var req;
      var settled = false;
      var timer = null;
      function finish(ok, val) {
        // 迟到的连接（超时后才 success）：关闭，避免占用
        if (settled) {
          if (ok && val && typeof val.close === 'function') {
            try { val.close(); } catch (e) { /* noop */ }
          }
          return;
        }
        settled = true;
        if (timer) { clearTimeout(timer); timer = null; }
        if (ok) resolve(val); else reject(val);
      }
      try {
        if (!global.indexedDB) throw new Error('indexedDB 不存在');
        req = global.indexedDB.open(DB_NAME, DB_VERSION);
      } catch (err) {
        finish(false, err);
        return;
      }
      if (!req) { finish(false, new Error('IndexedDB 不可用')); return; }

      req.onupgradeneeded = function () {
        var idb = req.result;
        Object.keys(STORES).forEach(function (name) {
          var def = STORES[name];
          var os;
          if (!idb.objectStoreNames.contains(name)) {
            os = idb.createObjectStore(name, { keyPath: def.keyPath });
          } else {
            // 老库升级：补齐后加的索引
            os = req.transaction.objectStore(name);
          }
          def.indexes.forEach(function (pair) {
            if (!os.indexNames.contains(pair[0])) {
              os.createIndex(pair[0], pair[1], { unique: false });
            }
          });
        });
      };
      req.onsuccess = function () { finish(true, req.result); };
      req.onerror = function () { finish(false, req.error || new Error('IndexedDB 打开失败')); };
      req.onblocked = function () { finish(false, new Error('IndexedDB 被其它标签页占用')); };
      // iOS Safari / Edge(WebKit) 下偶尔打开 IndexedDB 一直没有回调：超时后交给上层降级到 localStorage
      timer = setTimeout(function () {
        finish(false, new Error('IndexedDB 打开超时'));
      }, 6000);
    });
  }

  function tx(storeNames, write) {
    return new Promise(function (resolve, reject) {
      var t;
      try {
        t = db.transaction(storeNames, write ? 'readwrite' : 'readonly');
      } catch (err) { reject(err); return; }
      var result = { ok: true };
      t.oncomplete = function () { resolve(result); };
      t.onerror = function () { reject(t.error || new Error('事务失败')); };
      t.onabort = function () { reject(t.error || new Error('事务已中止')); };
      try {
        write.call(null, t, result);
      } catch (err) {
        try { t.abort(); } catch (e) { /* noop */ }
        reject(err);
      }
    });
  }

  function getAll(storeName, indexName, key) {
    return new Promise(function (resolve, reject) {
      var t;
      try {
        t = db.transaction(storeName, 'readonly');
      } catch (err) { reject(err); return; }
      var os = t.objectStore(storeName);
      var src = indexName ? os.index(indexName) : os;
      var req = key === undefined ? src.getAll() : src.getAll(key);
      req.onsuccess = function () { resolve(req.result || []); };
      req.onerror = function () { reject(req.error); };
    });
  }

  /* ---------------- localStorage 降级实现 ---------------- */

  var LS = {
    read: function (name) {
      try {
        var raw = global.localStorage.getItem(LS_PREFIX + name);
        return raw ? JSON.parse(raw) : [];
      } catch (err) { return []; }
    },
    write: function (name, list) {
      global.localStorage.setItem(LS_PREFIX + name, JSON.stringify(list));
    },
    upsert: function (name, rec) {
      var list = LS.read(name);
      var i = list.findIndex(function (x) { return x.id === rec.id; });
      if (i >= 0) list[i] = rec; else list.push(rec);
      LS.write(name, list);
      return rec;
    },
    remove: function (name, id) {
      var list = LS.read(name).filter(function (x) { return x.id !== id; });
      LS.write(name, list);
    }
  };

  function isLs() { return mode === 'ls'; }

  /* ---------------- 对外接口 ---------------- */

  var API = {
    uid: uid,
    getVersion: getVersion,
    getMode: getMode,
    canPhotos: canPhotos,

    /* 数据最后修改时间：内存缓存 → meta → 老数据推断 */
    getDataUpdatedAt: function () {
      if (dataUpdatedAt) return Promise.resolve(dataUpdatedAt);
      return API.getMeta(DATA_UPDATED_KEY).then(function (v) {
        if (timeOf(v)) {
          dataUpdatedAt = v;
          return v;
        }
        return inferDataUpdatedAt();
      }).catch(function () { return dataUpdatedAt || ''; });
    },
    setDataUpdatedAt: function (value) {
      if (!timeOf(value)) return Promise.resolve(dataUpdatedAt || '');
      var iso = new Date(value).toISOString();
      dataUpdatedAt = iso;
      return API.setMeta(DATA_UPDATED_KEY, iso).catch(function (err) {
        console.warn('[PJDB] 写入数据修改时间失败：', err && err.message);
        return null;
      }).then(function () { return iso; });
    },
    getDataExportedAt: function () {
      return API.getMeta(DATA_EXPORTED_KEY).then(function (v) {
        return timeOf(v) ? v : '';
      }).catch(function () { return ''; });
    },
    setDataExportedAt: function (value) {
      if (!timeOf(value)) return Promise.resolve('');
      var iso = new Date(value).toISOString();
      return API.setMeta(DATA_EXPORTED_KEY, iso).then(function () { return iso; }).catch(function () { return ''; });
    },

    init: function () {
      if (initPromise) return initPromise;
      initPromise = openIdb().then(function (idb) {
        db = idb;
        mode = 'idb';
        db.onversionchange = function () { try { db.close(); } catch (e) { /* noop */ } };
        return { mode: mode };
      }).catch(function (err) {
        console.warn('[PJDB] IndexedDB 不可用，降级到 localStorage：', err && err.message);
        mode = 'ls';
        return { mode: mode };
      }).then(function (res) {
        // 老版本只有 plants[].location 文本，这里幂等迁移成地点实体
        return API.migrateLocations().then(function (mig) {
          res.migration = mig;
          return res;
        }).catch(function (err) {
          console.warn('[PJDB] 地点迁移失败，已跳过：', err && err.message);
          res.migration = null;
          return res;
        });
      }).then(function (res) {
        // 老版本的光照需求是四个中文档位，一次性映射成地点环境同口径的六档 key
        return API.migrateLights().then(function (mig) {
          res.lightMigration = mig;
          return res;
        }).catch(function (err) {
          console.warn('[PJDB] 光照需求迁移失败，已跳过：', err && err.message);
          res.lightMigration = null;
          return res;
        });
      }).then(function (res) {
        // 老照片是内联 blob，拆成「文件 + 引用」后同图只占一份空间
        return API.migratePhotoBlobs().then(function (mig) {
          res.photoMigration = mig;
          return res;
        }).catch(function (err) {
          console.warn('[PJDB] 照片去重迁移失败，已跳过：', err && err.message);
          res.photoMigration = null;
          return res;
        });
      });
      return initPromise;
    },

    /* ---- 植物 ---- */
    listPlants: function () {
      if (isLs()) return Promise.resolve(LS.read('plants'));
      return getAll('plants');
    },
    getPlant: function (id) {
      if (isLs()) return Promise.resolve(LS.read('plants').find(function (p) { return p.id === id; }) || null);
      return new Promise(function (resolve, reject) {
        var t = db.transaction('plants', 'readonly');
        var req = t.objectStore('plants').get(id);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    },
    savePlant: function (plant) {
      bump();
      if (isLs()) return Promise.resolve(LS.upsert('plants', plant));
      return tx(['plants'], function (t) { t.objectStore('plants').put(plant); }).then(function () { return plant; });
    },
    savePlants: function (plants) {
      bump();
      if (isLs()) { plants.forEach(function (p) { LS.upsert('plants', p); }); return Promise.resolve(plants); }
      return tx(['plants'], function (t) {
        var os = t.objectStore('plants');
        plants.forEach(function (p) { os.put(p); });
      }).then(function () { return plants; });
    },
    deletePlant: function (id) {
      bump();
      return Promise.all([
        API.listLogs().then(function (logs) {
          var mine = logs.filter(function (l) { return l.plantId === id; });
          return Promise.all(mine.map(function (l) { return API.deleteLog(l.id, true); }));
        }),
        API.listPhotos().then(function (photos) {
          var mine = photos.filter(function (p) { return p.plantId === id; });
          return Promise.all(mine.map(function (p) { return API.deletePhoto(p.id, true); }));
        })
      ]).then(function () {
        if (isLs()) { LS.remove('plants', id); return; }
        return tx(['plants'], function (t) { t.objectStore('plants').delete(id); });
      });
    },

    /* ---- 地点 ---- */
    listLocations: function () {
      if (isLs()) return Promise.resolve(LS.read('locations'));
      return getAll('locations');
    },
    getLocation: function (id) {
      if (isLs()) return Promise.resolve(LS.read('locations').find(function (l) { return l.id === id; }) || null);
      return new Promise(function (resolve, reject) {
        var t = db.transaction('locations', 'readonly');
        var req = t.objectStore('locations').get(id);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    },
    saveLocation: function (loc) {
      bump();
      if (isLs()) return Promise.resolve(LS.upsert('locations', loc));
      return tx(['locations'], function (t) { t.objectStore('locations').put(loc); }).then(function () { return loc; });
    },
    saveLocations: function (list) {
      if (!list || !list.length) return Promise.resolve([]);
      bump();
      if (isLs()) { list.forEach(function (l) { LS.upsert('locations', l); }); return Promise.resolve(list); }
      return tx(['locations'], function (t) {
        var os = t.objectStore('locations');
        list.forEach(function (l) { os.put(l); });
      }).then(function () { return list; });
    },
    /* 删除地点：其下植物转为未分配（保留位置文字），并清除该地点的温度等记录 */
    deleteLocation: function (id) {
      bump();
      if (isLs()) {
        var plants = LS.read('plants').map(function (p) {
          if (p.locationId === id) { p.locationId = ''; p.updatedAt = nowIso(); }
          return p;
        });
        LS.write('plants', plants);
        LS.write('logs', LS.read('logs').filter(function (l) { return l.locationId !== id; }));
        LS.write('dailyEnv', LS.read('dailyEnv').filter(function (e) { return e.locationId !== id; }));
        LS.remove('locations', id);
        return Promise.resolve(true);
      }
      return new Promise(function (resolve, reject) {
        var t;
        try {
          t = db.transaction(['plants', 'logs', 'dailyEnv', 'locations'], 'readwrite');
        } catch (err) { reject(err); return; }
        t.oncomplete = function () { resolve(true); };
        t.onerror = function () { reject(t.error || new Error('删除地点失败')); };
        t.onabort = function () { reject(t.error || new Error('删除地点已中止')); };

        var ps = t.objectStore('plants');
        var cursor = ps.openCursor();
        cursor.onsuccess = function (ev) {
          var cur = ev.target.result;
          if (!cur) return;
          var p = cur.value;
          if (p.locationId === id) {
            p.locationId = '';
            p.updatedAt = nowIso();
            cur.update(p);
          }
          cur.continue();
        };

        var lgs = t.objectStore('logs');
        var lcur = lgs.openCursor();
        lcur.onsuccess = function (ev) {
          var cur = ev.target.result;
          if (!cur) return;
          if (cur.value.locationId === id) cur.delete();
          cur.continue();
        };

        var ecursor = t.objectStore('dailyEnv').openCursor();
        ecursor.onsuccess = function (ev) {
          var cur = ev.target.result;
          if (!cur) return;
          if (cur.value.locationId === id) cur.delete();
          cur.continue();
        };

        t.objectStore('locations').delete(id);
      });
    },

    /* ---- 城市与城市天气 ---- */
    listCities: function () {
      if (isLs()) return Promise.resolve(LS.read('cities'));
      return getAll('cities');
    },
    saveCity: function (city) {
      bump();
      if (isLs()) return Promise.resolve(LS.upsert('cities', city));
      return tx(['cities'], function (t) { t.objectStore('cities').put(city); }).then(function () { return city; });
    },
    saveCities: function (list) {
      if (!list || !list.length) return Promise.resolve([]);
      bump();
      if (isLs()) { list.forEach(function (c) { LS.upsert('cities', c); }); return Promise.resolve(list); }
      return tx(['cities'], function (t) {
        var os = t.objectStore('cities');
        list.forEach(function (c) { os.put(c); });
      }).then(function () { return list; });
    },
    deleteCity: function (id) {
      bump();
      return API.listLocations().then(function (list) {
        var changed = list.filter(function (l) { return l.cityId === id; }).map(function (l) {
          l.cityId = '';
          l.updatedAt = nowIso();
          return l;
        });
        return changed.length ? API.saveLocations(changed) : null;
      }).then(function () {
        return API.deleteCityWeatherByCity(id);
      }).then(function () {
        if (isLs()) { LS.remove('cities', id); return true; }
        return tx(['cities'], function (t) { t.objectStore('cities').delete(id); }).then(function () { return true; });
      });
    },
    listCityWeather: function () {
      if (isLs()) return Promise.resolve(LS.read('cityWeather'));
      return getAll('cityWeather');
    },
    saveCityWeather: function (item) {
      bump();
      if (isLs()) return Promise.resolve(LS.upsert('cityWeather', item));
      return tx(['cityWeather'], function (t) { t.objectStore('cityWeather').put(item); }).then(function () { return item; });
    },
    saveCityWeathers: function (list) {
      if (!list || !list.length) return Promise.resolve([]);
      bump();
      if (isLs()) { list.forEach(function (w) { LS.upsert('cityWeather', w); }); return Promise.resolve(list); }
      return tx(['cityWeather'], function (t) {
        var os = t.objectStore('cityWeather');
        list.forEach(function (w) { os.put(w); });
      }).then(function () { return list; });
    },
    upsertCityWeathers: function (list) {
      if (!list || !list.length) return Promise.resolve([]);
      bump();
      return API.listCityWeather().then(function (all) {
        var byKey = {};
        all.forEach(function (w) {
          var key = w.cityDay || ((w.cityId || '') + '|' + (w.day || ''));
          if (key) byKey[key] = w;
        });
        var out = list.map(function (w) {
          var key = w.cityDay || ((w.cityId || '') + '|' + (w.day || ''));
          var exist = byKey[key];
          var rec = {};
          Object.keys(w || {}).forEach(function (k) { rec[k] = w[k]; });
          rec.cityDay = key;
          rec.id = exist && exist.id ? exist.id : (rec.id || API.uid('cw'));
          rec.createdAt = (exist && exist.createdAt) || rec.createdAt || nowIso();
          rec.updatedAt = nowIso();
          byKey[key] = rec;
          return rec;
        });
        return API.saveCityWeathers(out);
      });
    },
    deleteCityWeatherByCity: function (cityId) {
      bump();
      if (isLs()) {
        LS.write('cityWeather', LS.read('cityWeather').filter(function (w) { return w.cityId !== cityId; }));
        return Promise.resolve(true);
      }
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['cityWeather'], 'readwrite'); }
        catch (err) { reject(err); return; }
        var cursor = t.objectStore('cityWeather').openCursor();
        cursor.onsuccess = function (ev) {
          var cur = ev.target.result;
          if (!cur) return;
          if (cur.value.cityId === cityId) cur.delete();
          cur.continue();
        };
        t.oncomplete = function () { resolve(true); };
        t.onerror = function () { reject(t.error || new Error('删除城市天气失败')); };
      });
    },
    clearCityWeather: function () {
      bump();
      if (isLs()) { LS.write('cityWeather', []); return Promise.resolve(true); }
      return tx(['cityWeather'], function (t) { t.objectStore('cityWeather').clear(); }).then(function () { return true; });
    },

    /* ---- 每日环境（地点 × 天，唯一） ---- */
    listDailyEnv: function () {
      if (isLs()) return Promise.resolve(LS.read('dailyEnv'));
      return getAll('dailyEnv');
    },
    getDailyEnvByDay: function (locationId, day) {
      var key = locationId + '|' + day;
      if (isLs()) {
        return Promise.resolve(LS.read('dailyEnv').filter(function (e) {
          return (e.locationDay || (e.locationId + '|' + e.day)) === key;
        })[0] || null);
      }
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction('dailyEnv', 'readonly'); } catch (err) { reject(err); return; }
        var req = t.objectStore('dailyEnv').index('locationDay').get(key);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      });
    },
    saveDailyEnv: function (env) {
      bump();
      if (isLs()) return Promise.resolve(LS.upsert('dailyEnv', env));
      return tx(['dailyEnv'], function (t) { t.objectStore('dailyEnv').put(env); }).then(function () { return env; });
    },
    saveDailyEnvs: function (list) {
      if (!list || !list.length) return Promise.resolve([]);
      bump();
      if (isLs()) { list.forEach(function (e) { LS.upsert('dailyEnv', e); }); return Promise.resolve(list); }
      return tx(['dailyEnv'], function (t) {
        var os = t.objectStore('dailyEnv');
        list.forEach(function (e) { os.put(e); });
      }).then(function () { return list; });
    },
    /* 同地点同天唯一：命中已有记录则沿用其 id/createdAt。
     * 按字段部分更新：item 中未提供的字段（undefined）保留已有值；
     * 显式传 null / '' / [] 表示清空该字段。 */
    upsertDailyEnvs: function (list) {
      if (!list || !list.length) return Promise.resolve([]);
      bump();

      function pickField(item, exist, key, fallback) {
        if (item[key] !== undefined) return item[key];
        if (exist && exist[key] !== undefined) return exist[key];
        return fallback;
      }

      function mergeWith(exist, item) {
        var stamp = nowIso();
        return {
          id: exist && exist.id ? exist.id : (item.id || uid('env')),
          locationId: item.locationId,
          locationDay: item.locationId + '|' + item.day,
          day: item.day,
          tempHigh: pickField(item, exist, 'tempHigh', null),
          tempLow: pickField(item, exist, 'tempLow', null),
          sunSegments: pickField(item, exist, 'sunSegments', []),
          sunLevel: pickField(item, exist, 'sunLevel', ''),
          growSegments: pickField(item, exist, 'growSegments', []),
          note: pickField(item, exist, 'note', ''),
          createdAt: (exist && exist.createdAt) || item.createdAt || stamp,
          updatedAt: stamp
        };
      }

      if (isLs()) {
        var all = LS.read('dailyEnv');
        var byKey = {};
        all.forEach(function (e) {
          byKey[e.locationDay || (e.locationId + '|' + e.day)] = e;
        });
        var out = [];
        list.forEach(function (item) {
          var key = item.locationId + '|' + item.day;
          var rec = mergeWith(byKey[key], item);
          byKey[key] = rec;
          out.push(rec);
        });
        LS.write('dailyEnv', Object.keys(byKey).map(function (k) { return byKey[k]; }));
        return Promise.resolve(out);
      }

      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['dailyEnv'], 'readwrite'); } catch (err) { reject(err); return; }
        var os = t.objectStore('dailyEnv');
        var idx = os.index('locationDay');
        var merged = [];
        t.oncomplete = function () { resolve(merged); };
        t.onerror = function () { reject(t.error || new Error('保存环境记录失败')); };
        t.onabort = function () { reject(t.error || new Error('保存环境记录已中止')); };

        list.forEach(function (item) {
          var key = item.locationId + '|' + item.day;
          var req = idx.get(key);
          req.onsuccess = function () {
            var rec = mergeWith(req.result, item);
            os.put(rec);
            merged.push(rec);
          };
        });
      });
    },
    deleteDailyEnv: function (id) {
      bump();
      if (isLs()) { LS.remove('dailyEnv', id); return Promise.resolve(true); }
      return tx(['dailyEnv'], function (t) { t.objectStore('dailyEnv').delete(id); }).then(function () { return true; });
    },
    deleteDailyEnvByLocation: function (locationId) {
      bump();
      if (isLs()) {
        LS.write('dailyEnv', LS.read('dailyEnv').filter(function (e) { return e.locationId !== locationId; }));
        return Promise.resolve(true);
      }
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['dailyEnv'], 'readwrite'); } catch (err) { reject(err); return; }
        t.oncomplete = function () { resolve(true); };
        t.onerror = function () { reject(t.error || new Error('删除环境记录失败')); };
        var cur = t.objectStore('dailyEnv').openCursor();
        cur.onsuccess = function (ev) {
          var c = ev.target.result;
          if (!c) return;
          if (c.value.locationId === locationId) c.delete();
          c.continue();
        };
      });
    },
    getMeta: function (key) {
      if (isLs()) {
        try {
          var raw = global.localStorage.getItem(LS_PREFIX + 'meta');
          var obj = raw ? JSON.parse(raw) : {};
          return Promise.resolve(obj[key]);
        } catch (err) { return Promise.resolve(undefined); }
      }
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction('meta', 'readonly'); } catch (err) { reject(err); return; }
        var req = t.objectStore('meta').get(key);
        req.onsuccess = function () { resolve(req.result ? req.result.value : undefined); };
        req.onerror = function () { reject(req.error); };
      });
    },
    setMeta: function (key, value) {
      if (isLs()) {
        try {
          var raw = global.localStorage.getItem(LS_PREFIX + 'meta');
          var obj = raw ? JSON.parse(raw) : {};
          obj[key] = value;
          global.localStorage.setItem(LS_PREFIX + 'meta', JSON.stringify(obj));
          return Promise.resolve(true);
        } catch (err) { return Promise.reject(err); }
      }
      return tx(['meta'], function (t) {
        t.objectStore('meta').put({ key: key, value: value });
      }).then(function () { return true; });
    },
    /* 备份目录句柄：FileSystemDirectoryHandle 只能存 IndexedDB（结构化克隆），
     * localStorage 模式不支持，统一返回 null。 */
    getBackupDir: function () {
      if (isLs() || typeof indexedDB === 'undefined') return Promise.resolve(null);
      return new Promise(function (resolve) {
        var t;
        try { t = db.transaction('meta', 'readonly'); } catch (err) { resolve(null); return; }
        var req = t.objectStore('meta').get('backupDirHandle');
        req.onsuccess = function () {
          resolve(req.result && req.result.value ? req.result.value : null);
        };
        req.onerror = function () { resolve(null); };
      });
    },
    setBackupDir: function (handle) {
      if (isLs() || typeof indexedDB === 'undefined') return Promise.reject(new Error('当前模式不支持固定目录'));
      return tx(['meta'], function (t) {
        t.objectStore('meta').put({ key: 'backupDirHandle', value: handle });
      }).then(function () { return true; });
    },
    clearBackupDir: function () {
      if (isLs() || typeof indexedDB === 'undefined') return Promise.resolve(false);
      return tx(['meta'], function (t) {
        t.objectStore('meta').delete('backupDirHandle');
      }).then(function () { return true; }).catch(function () { return false; });
    },
    /* 幂等迁移：把 plants[].location 文本升级成地点实体并回填 locationId
     * 迁移只做一次（meta.locMigrated 标记），否则用户删除地点后会被自动重建
     */
    migrateLocations: function () {
      return API.getMeta('locMigrated').then(function (flag) {
        if (flag) return { created: 0, linked: 0, skipped: true };
        return API.runLocationMigration();
      });
    },
    runLocationMigration: function () {
      return Promise.all([API.listLocations(), API.listPlants()]).then(function (res) {
        var locations = res[0] || [];
        var plants = res[1] || [];
        var byName = {};
        locations.forEach(function (l) {
          var key = String(l.name || '').trim();
          if (key) byName[key] = l;
        });

        var created = [];
        var changed = [];
        var stamp = nowIso();

        plants.forEach(function (p) {
          if (p.locationId) return;
          var name = typeof p.location === 'string' ? p.location.trim() : '';
          if (!name) return;
          var loc = byName[name];
          if (!loc) {
            loc = {
              id: uid('loc'),
              name: name,
              orientation: '',
              ventilation: '',
              note: '',
              createdAt: stamp,
              updatedAt: stamp
            };
            byName[name] = loc;
            created.push(loc);
          }
          p.locationId = loc.id;
          p.location = loc.name;
          changed.push(p);
        });

        if (!created.length && !changed.length) {
          return API.setMeta('locMigrated', true).then(function () {
            return { created: 0, linked: 0 };
          });
        }

        return API.saveLocations(created).then(function () {
          if (!changed.length) return null;
          return API.savePlants(changed);
        }).then(function () {
          return API.setMeta('locMigrated', true);
        }).then(function () {
          return { created: created.length, linked: changed.length };
        });
      });
    },

    /* 幂等迁移：植物「光照需求」从旧的四个中文档位升级成与地点环境同口径的六档 key
     * 只做一次（meta.lightMigrated）；认不出的旧值保持原样，避免静默丢数据
     */
    migrateLights: function () {
      var ALIAS = { '全日照': 'direct', '明亮散射光': 'diffuse', '半阴': 'curtain', '耐阴': 'shade' };
      var KEYS = { direct: 1, glass: 1, curtain: 1, diffuse: 1, shade: 1, none: 1 };
      return API.getMeta('lightMigrated').then(function (flag) {
        if (flag) return { updated: 0, skipped: true };
        return API.listPlants().then(function (plants) {
          var changed = [];
          (plants || []).forEach(function (p) {
            var raw = typeof p.light === 'string' ? p.light.trim() : '';
            if (!raw || KEYS[raw] || !ALIAS[raw]) return;
            p.light = ALIAS[raw];
            p.updatedAt = nowIso();
            changed.push(p);
          });
          if (!changed.length) {
            return API.setMeta('lightMigrated', true).then(function () {
              return { updated: 0 };
            });
          }
          return API.savePlants(changed).then(function () {
            return API.setMeta('lightMigrated', true);
          }).then(function () {
            return { updated: changed.length };
          });
        });
      });
    },

    /* 幂等迁移：把内联 blob 的旧照片拆成「文件（按哈希去重）+ 引用（plantIds）」
     * 只做一次（meta.photoBlobsMigrated）；中途失败不写标记，下次启动重试
     */
    migratePhotoBlobs: function () {
      if (isLs()) return Promise.resolve({ migrated: 0, skipped: true });
      return API.getMeta(PHOTO_MIGRATED_KEY).then(function (flag) {
        if (flag) return { migrated: 0, skipped: true };
        return getAll('photos').then(function (list) {
          var todo = (list || []).filter(function (p) { return p && p.blob && !p.blobHash; });
          var migrated = 0;
          var chain = Promise.resolve();

          todo.forEach(function (p) {
            chain = chain.then(function () {
              return hashOfBlob(p.blob).then(function (hash) {
                return API.savePhotoBlob({
                  hash: hash,
                  mime: p.mime || 'image/jpeg',
                  w: p.w || 0,
                  h: p.h || 0,
                  blob: p.blob,
                  thumbBlob: p.thumbBlob || p.blob,
                  createdAt: p.createdAt || nowIso()
                }).then(function () {
                  var ref = normalizeRef(p);
                  ref.blobHash = hash;
                  return tx(['photos'], function (t) { t.objectStore('photos').put(ref); });
                });
              }).then(function () {
                migrated += 1;
              });
            });
          });

          return chain.then(function () {
            return API.setMeta(PHOTO_MIGRATED_KEY, true);
          }).then(function () {
            return { migrated: migrated };
          });
        });
      });
    },

    /* ---- 养护记录 ---- */
    listLogs: function () {
      if (isLs()) return Promise.resolve(LS.read('logs'));
      return getAll('logs');
    },
    saveLog: function (log) {
      bump();
      if (isLs()) return Promise.resolve(LS.upsert('logs', log));
      return tx(['logs'], function (t) { t.objectStore('logs').put(log); }).then(function () { return log; });
    },
    saveLogs: function (logs) {
      if (!logs || !logs.length) return Promise.resolve([]);
      bump();
      if (isLs()) { logs.forEach(function (l) { LS.upsert('logs', l); }); return Promise.resolve(logs); }
      return tx(['logs'], function (t) {
        var os = t.objectStore('logs');
        logs.forEach(function (l) { os.put(l); });
      }).then(function () { return logs; });
    },
    deleteLog: function (id, skipBump) {
      if (!skipBump) bump();
      if (isLs()) { LS.remove('logs', id); return Promise.resolve(true); }
      return tx(['logs'], function (t) { t.objectStore('logs').delete(id); }).then(function () { return true; });
    },
    /* 按 sourceId 批量删除（地点温度一次录入产生的多条记录） */
    deleteLogsBySource: function (sourceId) {
      if (!sourceId) return Promise.resolve(0);
      bump();
      if (isLs()) {
        var all = LS.read('logs');
        var kept = all.filter(function (l) { return l.sourceId !== sourceId; });
        LS.write('logs', kept);
        return Promise.resolve(all.length - kept.length);
      }
      return new Promise(function (resolve, reject) {
        var t;
        try {
          t = db.transaction(['logs'], 'readwrite');
        } catch (err) { reject(err); return; }
        var removed = 0;
        t.oncomplete = function () { resolve(removed); };
        t.onerror = function () { reject(t.error || new Error('删除失败')); };
        var cur = t.objectStore('logs').openCursor();
        cur.onsuccess = function (ev) {
          var c = ev.target.result;
          if (!c) return;
          if (c.value.sourceId === sourceId) { c.delete(); removed += 1; }
          c.continue();
        };
      });
    },

    /* ---- 照片（引用） ---- */
    listPhotos: function () {
      if (isLs()) return Promise.resolve([]);
      return getAll('photos').then(hydratePhotos);
    },
    getPhoto: function (id) {
      if (isLs()) return Promise.resolve(null);
      return new Promise(function (resolve, reject) {
        var t = db.transaction('photos', 'readonly');
        var req = t.objectStore('photos').get(id);
        req.onsuccess = function () { resolve(req.result || null); };
        req.onerror = function () { reject(req.error); };
      }).then(function (rec) {
        return rec ? hydratePhotos([rec]).then(function (list) { return list[0]; }) : null;
      });
    },
    listPhotoBlobs: readPhotoBlobs,
    /* 诊断：列出「引用存在但文件本体缺失」的照片，供控制台与界面提示使用 */
    auditPhotos: function () {
      return API.listPhotos().then(function (list) {
        var broken = (list || []).filter(function (p) { return p && p.blobMissing; })
          .map(function (p) {
            return { id: p.id, note: p.note || '', takenAt: p.takenAt || '', blobHash: p.blobHash || '' };
          });
        console.log('[PJ] 照片完整性检查:', { total: (list || []).length, broken: broken.length, brokenList: broken });
        return { total: (list || []).length, broken: broken };
      });
    },
    /* 写文件：同哈希已存在则直接复用，不重复占空间 */
    savePhotoBlob: function (file) {
      if (!file || !file.hash) return Promise.resolve('');
      if (isLs()) return Promise.resolve('');
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['photoBlobs'], 'readwrite'); } catch (err) { reject(err); return; }
        var os = t.objectStore('photoBlobs');
        var req = os.get(file.hash);
        req.onsuccess = function () {
          if (!req.result) os.put(file);
        };
        t.oncomplete = function () { resolve(file.hash); };
        t.onerror = function () { reject(t.error || new Error('保存照片文件失败')); };
        t.onabort = function () { reject(t.error || new Error('保存照片文件中止')); };
      });
    },
    /* 写引用（不含文件）：plantIds 去重合并 */
    savePhotoRef: function (photo) {
      if (isLs()) return Promise.reject(new Error('当前浏览器不支持本地存图'));
      var rec = normalizeRef(photo);
      bump();
      return tx(['photos'], function (t) { t.objectStore('photos').put(rec); }).then(function () {
        return markPhotosUpdated();
      }).then(function () { return rec; });
    },
    savePhoto: function (photo) {
      if (isLs()) return Promise.reject(new Error('当前浏览器不支持本地存图'));
      return savePhotoWithBlob(photo);
    },
    savePhotos: function (photos) {
      if (isLs()) return Promise.reject(new Error('当前浏览器不支持本地存图'));
      var list = photos || [];
      var out = [];
      var chain = Promise.resolve();
      list.forEach(function (p) {
        chain = chain.then(function () {
          return savePhotoWithBlob(p).then(function (ref) { out.push(ref); });
        });
      });
      return chain.then(function () { return out; });
    },
    /* 把已有照片关联到更多植物：只合并 plantIds，不动文件 */
    linkPhotoToPlants: function (photoId, plantIds) {
      if (isLs()) return Promise.resolve(0);
      var wanted = uniqueIds(plantIds || []);
      if (!photoId || !wanted.length) return Promise.resolve(0);
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['photos'], 'readwrite'); } catch (err) { reject(err); return; }
        var os = t.objectStore('photos');
        var added = 0;
        var req = os.get(photoId);
        req.onsuccess = function () {
          var rec = req.result;
          if (!rec) { resolve(0); return; }
          var ids = uniqueIds(Array.isArray(rec.plantIds) && rec.plantIds.length
            ? rec.plantIds
            : (rec.plantId ? [rec.plantId] : []));
          wanted.forEach(function (id) {
            if (ids.indexOf(id) < 0) { ids.push(id); added += 1; }
          });
          if (!added) { resolve(0); return; }
          rec.plantIds = ids;
          os.put(rec);
        };
        t.oncomplete = function () { resolve(added); };
        t.onerror = function () { reject(t.error || new Error('关联照片失败')); };
        t.onabort = function () { reject(t.error || new Error('关联照片中止')); };
      }).then(function (n) {
        if (!n) return 0;
        bump();
        return markPhotosUpdated().then(function () { return n; });
      });
    },
    /* 从某一株移除引用：没有引用者了才删记录；文件无人用才删 */
    removePhotoRef: function (photoId, plantId) {
      if (isLs()) return Promise.resolve({ removed: false, remaining: 0, blobDeleted: false, hash: '' });
      var result = { removed: false, remaining: 0, blobDeleted: false, hash: '' };
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['photos'], 'readwrite'); } catch (err) { reject(err); return; }
        var os = t.objectStore('photos');
        var req = os.get(photoId);
        req.onsuccess = function () {
          var rec = req.result;
          if (!rec) { resolve(result); return; }
          result.hash = rec.blobHash || '';
          var ids = uniqueIds(Array.isArray(rec.plantIds) && rec.plantIds.length
            ? rec.plantIds
            : (rec.plantId ? [rec.plantId] : []));
          var left = ids.filter(function (id) { return id !== plantId; });
          if (left.length) {
            rec.plantIds = left;
            if (rec.plantId === plantId) rec.plantId = left[0];
            os.put(rec);
            result.remaining = left.length;
          } else {
            os.delete(photoId);
            result.removed = true;
          }
        };
        t.oncomplete = function () { resolve(result); };
        t.onerror = function () { reject(t.error || new Error('移除照片引用失败')); };
        t.onabort = function () { reject(t.error || new Error('移除照片引用中止')); };
      }).then(function (res) {
        if (!res.removed) {
          if (res.remaining) {
            bump();
            return markPhotosUpdated().then(function () { return res; });
          }
          return res;
        }
        return API.deletePhotoBlobIfUnused(res.hash).then(function (deleted) {
          res.blobDeleted = deleted;
          return res;
        }).catch(function () { return res; }).then(function (out) {
          bump();
          return markPhotosUpdated().then(function () { return out; });
        });
      });
    },
    deletePhotoBlobIfUnused: function (hash) {
      if (!hash || isLs()) return Promise.resolve(false);
      return getAll('photos').then(function (list) {
        var used = (list || []).some(function (p) { return p.blobHash === hash; });
        if (used) return false;
        return tx(['photoBlobs'], function (t) { t.objectStore('photoBlobs').delete(hash); })
          .then(function () { return true; });
      });
    },
    /* 彻底删除（不分株）：整条引用 + 无人使用的文件 */
    deletePhoto: function (id, skipBump) {
      if (!skipBump) bump();
      if (isLs()) return Promise.resolve(true);
      var hash = '';
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['photos'], 'readwrite'); } catch (err) { reject(err); return; }
        var os = t.objectStore('photos');
        var req = os.get(id);
        req.onsuccess = function () {
          if (req.result) hash = req.result.blobHash || '';
          os.delete(id);
        };
        t.oncomplete = function () { resolve(true); };
        t.onerror = function () { reject(t.error || new Error('删除照片失败')); };
      }).then(function () {
        return hash ? API.deletePhotoBlobIfUnused(hash).catch(function () { return false; }) : null;
      }).then(function () {
        return markPhotosUpdated();
      }).then(function () { return true; });
    },

    /* ---- 照片同步状态（分包备份用） ---- */
    getPhotoUpdatedAt: function () {
      if (photoUpdatedAt) return Promise.resolve(photoUpdatedAt);
      return API.getMeta(PHOTO_UPDATED_KEY).then(function (v) {
        if (timeOf(v)) {
          photoUpdatedAt = v;
          return v;
        }
        return API.listPhotos().then(function (list) {
          var max = 0;
          (list || []).forEach(function (p) {
            var t = timeOf(p.createdAt) || timeOf(p.takenAt);
            if (t > max) max = t;
          });
          if (!max) return '';
          photoUpdatedAt = new Date(max).toISOString();
          return API.setMeta(PHOTO_UPDATED_KEY, photoUpdatedAt).catch(function () {
            return photoUpdatedAt;
          }).then(function () { return photoUpdatedAt; });
        });
      }).catch(function () { return photoUpdatedAt || ''; });
    },
    getPhotoExportedAt: function () {
      return API.getMeta(PHOTO_EXPORTED_KEY).then(function (v) {
        return timeOf(v) ? v : '';
      }).catch(function () { return ''; });
    },
    setPhotoExportedAt: function (value) {
      if (!timeOf(value)) return Promise.resolve('');
      var iso = new Date(value).toISOString();
      return API.setMeta(PHOTO_EXPORTED_KEY, iso).then(function () { return iso; }).catch(function () { return ''; });
    },
    listPendingPhotos: function () {
      return API.listPhotos().then(function (list) {
        return (list || []).filter(function (p) { return !p.exportedAt; });
      });
    },
    pendingPhotoStats: function () {
      return Promise.all([API.listPhotos(), readPhotoBlobs()]).then(function (res) {
        var all = res[0] || [];
        var files = res[1] || [];
        var byHash = {};
        files.forEach(function (b) { byHash[b.hash] = b; });

        var pending = all.filter(function (p) { return !p.exportedAt; });
        var seen = {};
        var bytes = 0;
        pending.forEach(function (p) {
          if (p.blobHash) {
            if (seen[p.blobHash]) return;
            seen[p.blobHash] = true;
          }
          var file = p.blobHash ? byHash[p.blobHash] : null;
          bytes += file ? blobBytes(file) : blobBytes(p);
        });

        var totalBytes = 0;
        files.forEach(function (b) { totalBytes += blobBytes(b); });
        return {
          count: pending.length,   // 待导出引用数
          total: all.length,       // 引用总数
          bytes: bytes,            // 待导出文件体积（同哈希只算一次）
          files: files.length,     // 唯一文件数
          refs: all.length,        // 引用数（= 张数展示口径）
          totalBytes: totalBytes
        };
      });
    },
    /* 标记已导出：只写 photos.exportedAt，不刷新照片/数据时间戳 */
    markPhotosExported: function (ids, at) {
      if (!ids || !ids.length) return Promise.resolve(0);
      var stamp = timeOf(at) ? new Date(at).toISOString() : nowIso();
      if (isLs()) return Promise.resolve(0);
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(['photos'], 'readwrite'); } catch (err) { reject(err); return; }
        var os = t.objectStore('photos');
        var done = 0;
        t.oncomplete = function () { resolve(done); };
        t.onerror = function () { reject(t.error || new Error('标记已导出失败')); };
        ids.forEach(function (id) {
          var req = os.get(id);
          req.onsuccess = function () {
            var rec = req.result;
            if (!rec) return;
            rec.exportedAt = stamp;
            os.put(rec);
            done += 1;
          };
        });
      });
    },
    /* 只替换文字数据，不动照片库（数据包做覆盖导入时用） */
    replaceData: function (payload) {
      bump();
      if (isLs()) {
        LS.write('plants', payload.plants || []);
        LS.write('locations', payload.locations || []);
        LS.write('cities', payload.cities || []);
        LS.write('cityWeather', payload.cityWeather || []);
        LS.write('dailyEnv', payload.dailyEnv || []);
        LS.write('logs', payload.logs || []);
        return Promise.resolve(true);
      }
      return tx(['plants', 'locations', 'cities', 'cityWeather', 'dailyEnv', 'logs'], function (t) {
        var ps = t.objectStore('plants');
        var lc = t.objectStore('locations');
        var cs = t.objectStore('cities');
        var cw = t.objectStore('cityWeather');
        var ev = t.objectStore('dailyEnv');
        var ls = t.objectStore('logs');
        ps.clear(); lc.clear(); cs.clear(); cw.clear(); ev.clear(); ls.clear();
        (payload.plants || []).forEach(function (p) { ps.put(p); });
        (payload.locations || []).forEach(function (l) { lc.put(l); });
        (payload.cities || []).forEach(function (c) { cs.put(c); });
        (payload.cityWeather || []).forEach(function (w) { cw.put(w); });
        (payload.dailyEnv || []).forEach(function (e) { ev.put(e); });
        (payload.logs || []).forEach(function (l) { ls.put(l); });
      }).then(function () { return true; });
    },
    /* 照片只补不删：按 id 覆盖写入，本机多余照片保留；同哈希文件自动复用 */
    mergePhotos: function (photos) {
      if (!photos || !photos.length) return Promise.resolve(0);
      if (isLs()) return Promise.resolve(0);
      var chain = Promise.resolve();
      var done = 0;
      photos.forEach(function (p) {
        chain = chain.then(function () {
          return savePhotoWithBlob(p).then(function () { done += 1; });
        });
      });
      return chain.then(function () {
        return markPhotosUpdated().then(function () { return done; });
      });
    },

    /* ---- 整体 ---- */
    dumpAll: function () {
      return Promise.all([
        API.listPlants(), API.listLogs(), API.listPhotos(), API.listLocations(),
        API.listCities(), API.listCityWeather(), API.listDailyEnv()
      ]).then(function (res) {
        return {
          plants: res[0], logs: res[1], photos: res[2], locations: res[3],
          cities: res[4], cityWeather: res[5], dailyEnv: res[6]
        };
      });
    },
    replaceAll: function (payload) {
      bump();
      if (isLs()) {
        LS.write('plants', payload.plants || []);
        LS.write('locations', payload.locations || []);
        LS.write('cities', payload.cities || []);
        LS.write('cityWeather', payload.cityWeather || []);
        LS.write('dailyEnv', payload.dailyEnv || []);
        LS.write('logs', payload.logs || []);
        return Promise.resolve(true);
      }
      var photos = payload.photos || [];
      return tx(['plants', 'locations', 'cities', 'cityWeather', 'dailyEnv', 'logs', 'photos', 'photoBlobs'], function (t) {
        var ps = t.objectStore('plants');
        var lc = t.objectStore('locations');
        var cs = t.objectStore('cities');
        var cw = t.objectStore('cityWeather');
        var ev = t.objectStore('dailyEnv');
        var ls = t.objectStore('logs');
        var ph = t.objectStore('photos');
        ps.clear(); lc.clear(); cs.clear(); cw.clear(); ev.clear(); ls.clear(); ph.clear();
        t.objectStore('photoBlobs').clear();
        (payload.plants || []).forEach(function (p) { ps.put(p); });
        (payload.locations || []).forEach(function (l) { lc.put(l); });
        (payload.cities || []).forEach(function (c) { cs.put(c); });
        (payload.cityWeather || []).forEach(function (w) { cw.put(w); });
        (payload.dailyEnv || []).forEach(function (e) { ev.put(e); });
        (payload.logs || []).forEach(function (l) { ls.put(l); });
      }).then(function () {
        // 照片走统一的「文件 + 引用」写入，顺带按内容去重
        return photos.length ? API.mergePhotos(photos) : null;
      }).then(function () { return markPhotosUpdated(); }).then(function () { return true; });
    },
    /* 合并写入：按 id 更新/补充，备份内容优先，本机独有的记录保留 */
    mergeAll: function (payload) {
      bump();
      var plants = payload.plants || [];
      var locations = payload.locations || [];
      var cities = payload.cities || [];
      var cityWeather = payload.cityWeather || [];
      var dailyEnv = payload.dailyEnv || [];
      var logs = payload.logs || [];
      var photos = payload.photos || [];
      if (isLs()) {
        [['plants', plants], ['locations', locations], ['cities', cities], ['cityWeather', cityWeather], ['dailyEnv', dailyEnv], ['logs', logs]].forEach(function (pair) {
          var list = LS.read(pair[0]);
          var index = {};
          list.forEach(function (x, i) { index[x.id] = i; });
          pair[1].forEach(function (x) {
            if (Object.prototype.hasOwnProperty.call(index, x.id)) list[index[x.id]] = x;
            else {
              index[x.id] = list.length;
              list.push(x);
            }
          });
          LS.write(pair[0], list);
        });
        return Promise.resolve(true);
      }
      return tx(['plants', 'locations', 'cities', 'cityWeather', 'dailyEnv', 'logs'], function (t) {
        var ps = t.objectStore('plants');
        var lc = t.objectStore('locations');
        var cs = t.objectStore('cities');
        var cw = t.objectStore('cityWeather');
        var ev = t.objectStore('dailyEnv');
        var ls = t.objectStore('logs');

        plants.forEach(function (p) { ps.put(p); });
        locations.forEach(function (l) { lc.put(l); });
        cities.forEach(function (c) { cs.put(c); });
        cityWeather.forEach(function (w) { cw.put(w); });
        dailyEnv.forEach(function (e) { ev.put(e); });
        logs.forEach(function (l) { ls.put(l); });
      }).then(function () {
        // 照片统一走「文件 + 引用」写入，同哈希自动复用
        return photos.length ? API.mergePhotos(photos) : null;
      }).then(function () {
        return photos.length ? markPhotosUpdated() : null;
      }).then(function () { return true; });
    },
    clearAll: function () {
      bump();
      if (isLs()) {
        LS.write('plants', []); LS.write('locations', []); LS.write('cities', []); LS.write('cityWeather', []);
        LS.write('dailyEnv', []); LS.write('logs', []);
        return Promise.resolve(true);
      }
      return tx(['plants', 'locations', 'cities', 'cityWeather', 'dailyEnv', 'logs', 'photos', 'photoBlobs', 'meta'], function (t) {
        t.objectStore('plants').clear();
        t.objectStore('locations').clear();
        t.objectStore('cities').clear();
        t.objectStore('cityWeather').clear();
        t.objectStore('dailyEnv').clear();
        t.objectStore('logs').clear();
        t.objectStore('photos').clear();
        t.objectStore('photoBlobs').clear();
      }).then(function () { return markPhotosUpdated(); }).then(function () { return true; });
    },
    estimate: function () {
      if (global.navigator && navigator.storage && navigator.storage.estimate) {
        return navigator.storage.estimate().then(function (e) {
          return { usage: e.usage || 0, quota: e.quota || 0 };
        }).catch(function () { return null; });
      }
      return Promise.resolve(null);
    }
  };

  trackMutations([
    'savePlant', 'savePlants', 'deletePlant',
    'saveLocation', 'saveLocations', 'deleteLocation',
    'saveCity', 'saveCities', 'deleteCity',
    'saveCityWeather', 'saveCityWeathers', 'upsertCityWeathers', 'deleteCityWeatherByCity', 'clearCityWeather',
    'saveDailyEnv', 'saveDailyEnvs', 'upsertDailyEnvs',
    'deleteDailyEnv', 'deleteDailyEnvByLocation',
    'saveLog', 'saveLogs', 'deleteLog', 'deleteLogsBySource',
    'savePhoto', 'savePhotos', 'deletePhoto',
    'replaceData', 'replaceAll', 'mergeAll', 'clearAll'
  ]);

  global.PJDB = API;
})(window);
