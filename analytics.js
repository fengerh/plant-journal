/* analytics.js —— 派生数据纯函数：间隔统计、到期判定、热力图、温度序列
 * 依赖数据版本号做记忆化，暴露 window.PJStats
 */
(function (global) {
  'use strict';

  var DAY = 86400000;

  var TYPES = {
    water: { label: '浇水', icon: '💧', color: '#2563EB', defaultDays: 7, valueLabel: '用量', unit: 'ml' },
    fertilize: { label: '施肥', icon: '🌱', color: '#F59E0B', defaultDays: 30, valueLabel: '用量', unit: 'g' },
    repot: { label: '换盆', icon: '🪴', color: '#92400E', defaultDays: 365, valueLabel: '盆径', unit: 'cm' },
    prune: { label: '修剪', icon: '✂️', color: '#10B981', defaultDays: 90, valueLabel: '—', unit: '' },
    temp: { label: '温度', icon: '🌡️', color: '#DC2626', defaultDays: 0, valueLabel: '温度', unit: '°C' },
    note: { label: '笔记', icon: '📝', color: '#93A29D', defaultDays: 0, valueLabel: '—', unit: '' }
  };

  function pad(n) { return n < 10 ? '0' + n : String(n); }

  function toDate(v) {
    if (v instanceof Date) return v;
    if (typeof v === 'string') {
      // 兼容 "2026-11-28" 与 ISO 串
      var d = new Date(v);
      if (!isNaN(d.getTime())) return d;
    }
    return new Date(v);
  }

  function dayKey(v) {
    var d = toDate(v);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function startOfDay(v) {
    var d = toDate(v);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }

  function daysBetween(a, b) {
    return Math.round((startOfDay(b) - startOfDay(a)) / DAY);
  }

  function fmtDate(v) {
    var d = toDate(v);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function fmtDateTime(v) {
    var d = toDate(v);
    return fmtDate(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  function relativeDay(v, now) {
    var n = now ? toDate(now) : new Date();
    var diff = daysBetween(v, n);
    if (diff <= 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff < 7) return diff + ' 天前';
    if (diff < 30) return Math.floor(diff / 7) + ' 周前';
    if (diff < 365) return Math.floor(diff / 30) + ' 个月前';
    return Math.floor(diff / 365) + ' 年前';
  }

  /* ---------------- 基础分组 ---------------- */

  function byPlant(logs) {
    var map = {};
    logs.forEach(function (l) {
      if (!l || !l.plantId) return;
      (map[l.plantId] = map[l.plantId] || []).push(l);
    });
    return map;
  }

  function sortedByAt(list, asc) {
    return list.slice().sort(function (a, b) {
      var d = toDate(a.at).getTime() - toDate(b.at).getTime();
      return asc ? d : -d;
    });
  }

  function lastOf(list, type) {
    var best = null;
    for (var i = 0; i < list.length; i += 1) {
      var l = list[i];
      if (l.type !== type) continue;
      if (!best || toDate(l.at).getTime() > toDate(best.at).getTime()) best = l;
    }
    return best;
  }

  function gapsOf(list, type) {
    var arr = sortedByAt(list.filter(function (l) { return l.type === type; }), true);
    var out = [];
    for (var i = 1; i < arr.length; i += 1) {
      var g = daysBetween(arr[i - 1].at, arr[i].at);
      if (g >= 0) out.push(g);
    }
    return { logs: arr, gaps: out };
  }

  function mean(arr) {
    if (!arr.length) return 0;
    var s = 0;
    for (var i = 0; i < arr.length; i += 1) s += arr[i];
    return s / arr.length;
  }

  function median(arr) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function round1(n) { return Math.round(n * 10) / 10; }

  function numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = typeof v === 'number' ? v : parseFloat(v);
    return isNaN(n) ? null : n;
  }

  /* ---------------- 养护周期规则：区间 + 温度分档 ---------------- */

  // 每个地点「最新一条有温度」的环境：今天只记了日晒没温度时，继续往前找
  // 温度取高低温均值（单边缺失用存在的一边）；两边都没有的环境不参与周期提醒
  function latestEnvMap(envs) {
    var map = {};
    (envs || []).forEach(function (e) {
      if (!e || !e.locationId || !e.day) return;
      var cur = map[e.locationId];
      if (cur && cur.day >= e.day) return;
      var high = numOrNull(e.tempHigh);
      var low = numOrNull(e.tempLow);
      var temp = high !== null && low !== null ? round1((high + low) / 2) : (high !== null ? high : low);
      if (temp === null) return;   // 不覆盖之前有温度的那一天
      map[e.locationId] = { day: e.day, high: high, low: low, temp: temp };
    });
    return map;
  }

  // 当前温度：优先地点最新环境，缺失时回退该植物最近一次测温记录
  function plantTemp(plant, logs, envMap) {
    var env = plant && plant.locationId && envMap ? envMap[plant.locationId] : null;
    if (env && env.temp !== null && env.temp !== undefined) {
      // 保留当天高低温：跨档提醒需要知道最高温与最低温分别落在哪一档
      return { temp: env.temp, source: 'env', high: env.high, low: env.low, day: env.day };
    }
    var best = null;
    (logs || []).forEach(function (l) {
      if (!l || l.type !== 'temp') return;
      if (!plant || l.plantId !== plant.id) return;
      var v = numOrNull(l.value);
      if (v === null) return;
      if (!best || toDate(l.at).getTime() > toDate(best.at).getTime()) best = { at: l.at, value: v };
    });
    if (best) return { temp: best.value, source: 'log' };
    return { temp: null, source: '' };
  }

  function readRange(obj) {
    if (!obj || typeof obj !== 'object') return null;
    var min = numOrNull(obj.minDays);
    var max = numOrNull(obj.maxDays);
    if (min === null && max === null) return null;
    if (min === null) min = max;
    if (max === null) max = min;
    if (min < 0) min = 0;
    if (max < 0) max = 0;
    if (min > max) {
      var swap = min;
      min = max;
      max = swap;
    }
    return { minDays: min, maxDays: max };
  }

  // 温度越高越靠区间下限，越低越靠上限；没有温度信息时取区间中点
  function cycleTrigger(range, temp, bandMin, bandMax) {
    if (range.minDays === range.maxDays) return range.minDays;
    if (temp !== null && temp !== undefined && bandMin !== null && bandMax !== null && bandMax > bandMin) {
      var p = (temp - bandMin) / (bandMax - bandMin);
      if (p < 0) p = 0;
      if (p > 1) p = 1;
      return Math.round(range.maxDays - p * (range.maxDays - range.minDays));
    }
    if (bandMin !== null && bandMax === null) return range.minDays;   // 只有下界：偏热段
    if (bandMax !== null && bandMin === null) return range.maxDays;   // 只有上界：偏冷段
    return Math.round((range.minDays + range.maxDays) / 2);
  }

  /* 下界含、上界不含、留空不限；从上到下第一个命中即返回 */
  function findBand(bands, value) {
    if (value === null || value === undefined) return null;
    for (var i = 0; i < bands.length; i += 1) {
      var band = bands[i];
      if (!band || typeof band !== 'object') continue;
      var lo = numOrNull(band.tempMin);
      var hi = numOrNull(band.tempMax);
      if (lo !== null && value < lo) continue;
      if (hi !== null && value >= hi) continue;
      return { band: band, index: i };
    }
    return null;
  }

  /* 解析一株植物的周期规则：
   * - scoped='band' 命中温度分档；'base' 用基础区间；'avg' 沿用历史平均
   * - 第五参数 bounds 可选：{high, low}，当天高低温跨档时只把 trigger 取两档平均
   */
  function resolveCycle(rule, temp, fallbackDays, tempSource, bounds) {
    var source = tempSource || '';
    var out = {
      scoped: 'avg',
      minDays: fallbackDays,
      maxDays: fallbackDays,
      trigger: fallbackDays,
      temp: temp === undefined ? null : temp,
      tempSource: source,
      bandIndex: -1,
      bandTempMin: null,
      bandTempMax: null
    };
    if (!rule || typeof rule !== 'object') return out;

    var base = readRange(rule);
    var bands = Array.isArray(rule.bands) ? rule.bands : [];
    var matched = findBand(bands, temp);
    var hit = matched ? matched.band : null;
    var hitIndex = matched ? matched.index : -1;

    var bandRange = hit ? readRange(hit) : null;
    var range = bandRange || base;
    if (!range) return out;

    out.scoped = bandRange ? 'band' : 'base';
    out.minDays = range.minDays;
    out.maxDays = range.maxDays;
    out.bandIndex = bandRange ? hitIndex : -1;
    out.bandTempMin = bandRange ? numOrNull(hit.tempMin) : null;
    out.bandTempMax = bandRange ? numOrNull(hit.tempMax) : null;
    out.trigger = cycleTrigger(range, temp, out.bandTempMin, out.bandTempMax);

    // 当天高低温分属不同温度档：只把提醒阈值取两档平均，周期区间与逾期判断仍按均值那一档
    if (source === 'env' && out.scoped === 'band' && bounds && typeof bounds === 'object') {
      var high = numOrNull(bounds.high);
      var low = numOrNull(bounds.low);
      if (high !== null && low !== null) {
        var highMatch = findBand(bands, high);
        var lowMatch = findBand(bands, low);
        if (highMatch && lowMatch && highMatch.index !== lowMatch.index) {
          var highRange = readRange(highMatch.band);
          var lowRange = readRange(lowMatch.band);
          if (highRange && lowRange) {
            var highTrigger = cycleTrigger(
              highRange, high,
              numOrNull(highMatch.band.tempMin), numOrNull(highMatch.band.tempMax)
            );
            var lowTrigger = cycleTrigger(
              lowRange, low,
              numOrNull(lowMatch.band.tempMin), numOrNull(lowMatch.band.tempMax)
            );
            out.trigger = Math.round((highTrigger + lowTrigger) / 2);
            out.crossBands = {
              highIndex: highMatch.index,
              lowIndex: lowMatch.index,
              highTemp: high,
              lowTemp: low
            };
          }
        }
      }
    }

    return out;
  }

  function statusFromPlan(daysSince, plan) {
    if (daysSince === null) return 'none';
    if (plan.scoped === 'avg') {
      // 没填规则时保持原来的「平均间隔 / 超期」口径
      var avg = plan.trigger;
      if (daysSince >= Math.max(avg * 1.5, avg + 3)) return 'overdue';
      if (daysSince >= avg) return 'due';
      return 'ok';
    }
    if (daysSince >= plan.maxDays) return 'overdue';
    if (daysSince >= plan.trigger) return 'due';
    return 'ok';
  }

  /* ---------------- 温度舒适区间与近 7 天风险 ---------------- */

  var TEMP_COMFORT_DEFAULT = { min: 5, max: 25, alarmLow: 0, alarmHigh: 30 };
  var TEMP_COMFORT_RECENT_DAYS = 7;
  var TEMP_HIGH_DIFF_IGNORE = 5; // 最高温 - 日均温 > 5℃ 视为短时波动，不触发高温警报

  // 季节对高温预警的阈值放宽（低温预警不受季节影响）：夏季从严，春秋略放宽，冬季短时升温多为日照有益
  var TEMP_SEASON_POLICY = {
    spring: { label: '春季', highBonus: 2 },
    summer: { label: '夏季', highBonus: 0 },
    autumn: { label: '秋季', highBonus: 2 },
    winter: { label: '冬季', highBonus: 4 }
  };

  function tempSeasonOf(n) {
    var d = n ? toDate(n) : new Date();
    var m = d.getMonth() + 1;
    var key = (m >= 3 && m <= 5) ? 'spring'
      : (m >= 6 && m <= 8) ? 'summer'
        : (m >= 9 && m <= 11) ? 'autumn' : 'winter';
    var p = TEMP_SEASON_POLICY[key];
    return { season: key, label: p.label, highBonus: p.highBonus };
  }

  function validTemp(v) {
    var n = numOrNull(v);
    return n === null ? null : n;
  }

  function tempComfortOf(plant) {
    var min = plant ? validTemp(plant.tempComfortMin) : null;
    var max = plant ? validTemp(plant.tempComfortMax) : null;
    if (min === null) min = TEMP_COMFORT_DEFAULT.min;
    if (max === null) max = TEMP_COMFORT_DEFAULT.max;
    if (min < -20 || min > 60) min = TEMP_COMFORT_DEFAULT.min;
    if (max < -20 || max > 60) max = TEMP_COMFORT_DEFAULT.max;
    if (min > max) {
      var t = min;
      min = max;
      max = t;
    }
    if (min === max) {
      min = TEMP_COMFORT_DEFAULT.min;
      max = TEMP_COMFORT_DEFAULT.max;
    }
    var low = plant ? validTemp(plant.tempAlarmLow) : null;
    var high = plant ? validTemp(plant.tempAlarmHigh) : null;
    if (low === null || low < -30 || low > 60 || low >= min) low = round1(min - 5);
    if (high === null || high < -30 || high > 60 || high <= max) high = round1(max + 5);
    return { min: min, max: max, alarmLow: low, alarmHigh: high };
  }

  function tempColdLevelOf(v, comfort) {
    var c = comfort || TEMP_COMFORT_DEFAULT;
    if (v === null || v === undefined || isNaN(v)) {
      return { level: 'unknown', kind: 'unknown', label: '暂无温度数据', short: '暂无' };
    }
    var n = Number(v);
    if (n < c.alarmLow) {
      return { level: 'danger', kind: 'cold-danger', label: '冻伤冻死风险', short: '冻伤' };
    }
    if (n < c.min) {
      return { level: 'warn', kind: 'cold-warn', label: '不生长（低温）', short: '低温' };
    }
    return { level: 'ok', kind: 'ok', label: '正常生长', short: '适宜' };
  }

  function tempHeatLevelOf(v, comfort, highBonus) {
    var c = comfort || TEMP_COMFORT_DEFAULT;
    if (v === null || v === undefined || isNaN(v)) {
      return { level: 'unknown', kind: 'unknown', label: '暂无温度数据', short: '暂无' };
    }
    var bonus = validTemp(highBonus) || 0;
    var heatMax = c.max + bonus;
    var heatAlarm = c.alarmHigh + bonus;
    var n = Number(v);
    if (n <= heatMax) return { level: 'ok', kind: 'ok', label: '正常生长', short: '适宜' };
    if (n < heatAlarm) return { level: 'warn', kind: 'hot-warn', label: '偏热', short: '偏热' };
    return { level: 'danger', kind: 'hot-danger', label: '不生长（高温）', short: '高温' };
  }

  function tempLevelOf(t, comfort, highBonus) {
    var v = validTemp(t);
    if (v === null) {
      return { level: 'unknown', kind: 'unknown', label: '暂无温度数据', short: '暂无' };
    }
    var cold = tempColdLevelOf(v, comfort);
    if (cold.level !== 'ok') return cold;
    return tempHeatLevelOf(v, comfort, highBonus);
  }

  /**
   * 近 7 天（含今天）温度状态（分级预警）：
   * - 优先地点 dailyEnv；没有时回退植物测温记录（type=temp）
   * - 低温：取窗口内每日最低温的最小值，按低温阈值判定（不受季节/短时波动影响）
   * - 高温：逐日先算日均温（高低温均值；单边时取有值边），日均温始终参与高温判定；
   *   最高温仅当「最高温 - 日均温 ≤ 5℃」才作为参考，差值 > 5℃ 视为短时波动忽略（植物实际需要）
   * - 季节放宽高温阈值：春/秋 +2℃、夏 +0℃、冬 +4℃
   * - 冷/热分别取最严重等级，再取整体最严重；current 取最新一天日均温/最近测温
   */
  function tempComfortStatus(plant, envs, logs, now) {
    var comfort = tempComfortOf(plant);
    var n = now ? toDate(now) : new Date();
    var policy = tempSeasonOf(n);
    var highBonus = policy.highBonus;
    var todayKey = dayKey(n);
    var fromKey = dayKey(new Date(n.getFullYear(), n.getMonth(), n.getDate() - (TEMP_COMFORT_RECENT_DAYS - 1)));
    var base = {
      comfort: comfort,
      season: policy.season,
      seasonLabel: policy.label,
      highBonus: highBonus,
      heatWarnAbove: round1(comfort.max + highBonus),
      heatAlarmAt: round1(comfort.alarmHigh + highBonus)
    };
    var source = '';
    var latest = null;
    var latestAt = 0;
    var coldCandidates = [];
    var heatCandidates = [];
    var ignoredHighs = [];
    var rawHigh = null;
    var meanPeak = null;
    var daySet = {};

    function addDay(day, high, low) {
      if (high === null && low === null) return;
      var mean = (high !== null && low !== null) ? round1((high + low) / 2) : (high !== null ? high : low);
      daySet[day] = true;
      coldCandidates.push({ temp: low !== null ? low : high, day: day });
      // 日均温始终参与高温判定（代表持续温度）
      heatCandidates.push({ temp: mean, day: day, kind: 'mean', mean: mean, high: high, low: low });
      if (!meanPeak || mean > meanPeak.temp) meanPeak = { temp: mean, day: day };
      if (high !== null) {
        if (!rawHigh || high > rawHigh.temp) rawHigh = { temp: high, day: day };
        var diff = high - mean;
        if (diff > TEMP_HIGH_DIFF_IGNORE + 1e-9) {
          // 最高温比日均温高出 5℃ 以上：按短时波动忽略，不触发高温警报
          ignoredHighs.push({ day: day, high: high, mean: mean, diff: round1(diff) });
        } else {
          heatCandidates.push({ temp: high, day: day, kind: 'high', mean: mean, high: high, low: low });
        }
      }
      if (!latest || day >= latest.day) latest = { temp: mean, day: day };
    }

    if (plant && plant.locationId) {
      (envs || []).forEach(function (e) {
        if (!e || e.locationId !== plant.locationId || !e.day) return;
        if (e.day < fromKey || e.day > todayKey) return;
        addDay(e.day, validTemp(e.tempHigh), validTemp(e.tempLow));
      });
      if (Object.keys(daySet).length) source = 'env';
    }

    if (!source) {
      (logs || []).forEach(function (l) {
        if (!l || l.type !== 'temp' || !plant || l.plantId !== plant.id) return;
        var v = validTemp(l.value);
        if (v === null) return;
        var k = dayKey(l.at);
        if (k < fromKey || k > todayKey) return;
        daySet[k] = true;
        coldCandidates.push({ temp: v, day: k });
        heatCandidates.push({ temp: v, day: k, kind: 'mean', mean: v, high: null, low: null });
        if (!meanPeak || v > meanPeak.temp) meanPeak = { temp: v, day: k };
        if (!rawHigh || v > rawHigh.temp) rawHigh = { temp: v, day: k };
        var at = toDate(l.at).getTime();
        if (!latest || at >= latestAt) {
          latest = { temp: v, day: k };
          latestAt = at;
        }
      });
      if (Object.keys(daySet).length) source = 'log';
    }

    if (!coldCandidates.length) {
      var unknown = { level: 'unknown', kind: 'unknown', label: '暂无温度数据', short: '暂无' };
      return Object.assign({}, base, {
        level: unknown.level, kind: unknown.kind, label: unknown.label, short: unknown.short,
        current: null, currentDay: '',
        coldMin: null, coldMinDay: '',
        heatMax: null, heatMaxDay: '', heatTempKind: '',
        heatRawMax: null, heatRawMaxDay: '',
        heatMeanMax: null, heatMeanMaxDay: '',
        ignoredHighCount: 0, ignoredHighDays: [],
        days: 0, source: source,
        coldStatus: unknown, hotStatus: unknown
      });
    }

    var cold = null;
    coldCandidates.forEach(function (v) {
      if (!cold || v.temp < cold.temp) cold = v;
    });

    var rank = { unknown: -1, ok: 0, warn: 1, danger: 2 };
    var heatPick = null;
    heatCandidates.forEach(function (c) {
      var st = tempHeatLevelOf(c.temp, comfort, highBonus);
      if (!heatPick ||
          rank[st.level] > rank[heatPick.status.level] ||
          (rank[st.level] === rank[heatPick.status.level] && c.temp > heatPick.c.temp)) {
        heatPick = { c: c, status: st };
      }
    });

    var coldStatus = tempColdLevelOf(cold.temp, comfort);
    var hotStatus = heatPick.status;
    var primary = coldStatus;
    if (rank[hotStatus.level] > rank[coldStatus.level]) primary = hotStatus;

    return Object.assign({}, base, {
      level: primary.level,
      kind: primary.kind,
      label: primary.label,
      short: primary.short,
      current: latest ? latest.temp : null,
      currentDay: latest ? latest.day : '',
      coldMin: cold.temp,
      coldMinDay: cold.day,
      heatMax: heatPick.c.temp,
      heatMaxDay: heatPick.c.day,
      heatTempKind: heatPick.c.kind,
      heatRawMax: rawHigh ? rawHigh.temp : null,
      heatRawMaxDay: rawHigh ? rawHigh.day : '',
      heatMeanMax: meanPeak ? meanPeak.temp : null,
      heatMeanMaxDay: meanPeak ? meanPeak.day : '',
      ignoredHighCount: ignoredHighs.length,
      ignoredHighDays: ignoredHighs,
      days: Object.keys(daySet).length,
      source: source,
      coldStatus: coldStatus,
      hotStatus: hotStatus
    });
  }

  /* ---------------- 单株统计 ---------------- */

  function plantStats(plant, logs, now, envMap) {
    var n = now ? toDate(now) : new Date();
    var list = logs.filter(function (l) { return l.plantId === plant.id; });

    var water = gapsOf(list, 'water');
    var fert = gapsOf(list, 'fertilize');
    var repot = gapsOf(list, 'repot');
    var prune = gapsOf(list, 'prune');

    var lastWater = water.logs.length ? water.logs[water.logs.length - 1] : null;
    var lastFert = fert.logs.length ? fert.logs[fert.logs.length - 1] : null;
    var lastRepot = repot.logs.length ? repot.logs[repot.logs.length - 1] : null;
    var lastPrune = prune.logs.length ? prune.logs[prune.logs.length - 1] : null;

    var avgWater = water.gaps.length ? round1(mean(water.gaps)) : TYPES.water.defaultDays;
    var avgFert = fert.gaps.length ? round1(mean(fert.gaps)) : TYPES.fertilize.defaultDays;
    var avgRepot = repot.gaps.length ? round1(mean(repot.gaps)) : TYPES.repot.defaultDays;
    var avgPrune = prune.gaps.length ? round1(mean(prune.gaps)) : TYPES.prune.defaultDays;

    var daysSinceWater = lastWater ? daysBetween(lastWater.at, n) : null;
    var daysSinceFert = lastFert ? daysBetween(lastFert.at, n) : null;
    var daysSinceRepot = lastRepot ? daysBetween(lastRepot.at, n) : null;
    var daysSincePrune = lastPrune ? daysBetween(lastPrune.at, n) : null;

    var tempInfo = plantTemp(plant, logs, envMap);
    // 只有浇水提醒按当天高低温跨档平均；施肥等仍按单一温度口径
    var waterPlan = resolveCycle(plant.waterRule, tempInfo.temp, avgWater, tempInfo.source, tempInfo);
    var fertPlan = resolveCycle(plant.fertRule, tempInfo.temp, avgFert, tempInfo.source);
    var repotPlan = resolveCycle(null, tempInfo.temp, avgRepot, tempInfo.source);
    var prunePlan = resolveCycle(null, tempInfo.temp, avgPrune, tempInfo.source);

    var waterStatus = statusFromPlan(daysSinceWater, waterPlan);
    var fertStatus = statusFromPlan(daysSinceFert, fertPlan);
    var repotStatus = statusFromPlan(daysSinceRepot, repotPlan);
    var pruneStatus = statusFromPlan(daysSincePrune, prunePlan);

    return {
      plantId: plant.id,
      waterCount: water.logs.length,
      fertCount: fert.logs.length,
      repotCount: repot.logs.length,
      pruneCount: prune.logs.length,
      logCount: list.length,
      lastWaterAt: lastWater ? lastWater.at : null,
      lastFertAt: lastFert ? lastFert.at : null,
      lastRepotAt: lastRepot ? lastRepot.at : null,
      lastPruneAt: lastPrune ? lastPrune.at : null,
      daysSinceWater: daysSinceWater,
      daysSinceFert: daysSinceFert,
      daysSinceRepot: daysSinceRepot,
      daysSincePrune: daysSincePrune,
      avgWater: avgWater,
      avgFert: avgFert,
      avgRepot: avgRepot,
      avgPrune: avgPrune,
      medianWater: water.gaps.length ? median(water.gaps) : TYPES.water.defaultDays,
      nextWaterIn: daysSinceWater === null ? null : Math.round(waterPlan.trigger - daysSinceWater),
      nextFertIn: daysSinceFert === null ? null : Math.round(fertPlan.trigger - daysSinceFert),
      nextRepotIn: daysSinceRepot === null ? null : Math.round(repotPlan.trigger - daysSinceRepot),
      nextPruneIn: daysSincePrune === null ? null : Math.round(prunePlan.trigger - daysSincePrune),
      waterPlan: waterPlan,
      fertPlan: fertPlan,
      repotPlan: repotPlan,
      prunePlan: prunePlan,
      waterStatus: waterStatus,
      fertStatus: fertStatus,
      repotStatus: repotStatus,
      pruneStatus: pruneStatus,
      photoCount: 0
    };
  }

  /* 单株的浇水/施肥间隔序列，用于趋势图 */
  function intervalSeries(logs, plantId, type) {
    var list = logs.filter(function (l) { return l.plantId === plantId && l.type === type; });
    var arr = sortedByAt(list, true);
    var out = [];
    for (var i = 1; i < arr.length; i += 1) {
      out.push({
        at: arr[i].at,
        gap: daysBetween(arr[i - 1].at, arr[i].at),
        value: arr[i].value
      });
    }
    return { events: arr, series: out };
  }

  /* ---------------- 总览 ---------------- */

  function overview(plants, logs, now, envMap) {
    var n = now ? toDate(now) : new Date();
    var monthKey = n.getFullYear() + '-' + pad(n.getMonth() + 1);
    var active = plants.filter(function (p) { return !p.archived; });
    var waterThisMonth = 0;
    var logsThisMonth = 0;
    var waterLast30 = 0;
    var last7 = 0;
    var nowMs = n.getTime();

    logs.forEach(function (l) {
      var k = dayKey(l.at);
      if (k.slice(0, 7) === monthKey) {
        logsThisMonth += 1;
        if (l.type === 'water') waterThisMonth += 1;
      }
      // 与养护记录页的「近 N 天」筛选保持同一时间窗口
      var within30 = nowMs - toDate(l.at).getTime() <= 30 * 86400000;
      var within7 = nowMs - toDate(l.at).getTime() <= 7 * 86400000;
      if (within30 && l.type === 'water') waterLast30 += 1;
      if (within7) last7 += 1;
    });

    var dueList = [];
    active.forEach(function (p) {
      var s = plantStats(p, logs, n, envMap);
      if (s.waterStatus === 'due' || s.waterStatus === 'overdue') {
        dueList.push({ plant: p, stats: s, kind: 'water', rank: s.daysSinceWater === null ? 999 : s.daysSinceWater });
      } else if (s.fertStatus === 'due' || s.fertStatus === 'overdue') {
        dueList.push({ plant: p, stats: s, kind: 'fertilize', rank: s.daysSinceFert === null ? 999 : s.daysSinceFert });
      }
    });

    dueList.sort(function (a, b) { return b.rank - a.rank; });

    return {
      plantCount: active.length,
      archivedCount: plants.length - active.length,
      logCount: logs.length,
      waterThisMonth: waterThisMonth,
      waterLast30: waterLast30,
      logsThisMonth: logsThisMonth,
      last7: last7,
      dueList: dueList
    };
  }

  /* ---------------- 日历热力图 ---------------- */

  function heatmap(logs, year, now) {
    var n = now ? toDate(now) : new Date();
    var counts = {};
    var typesByDay = {};

    logs.forEach(function (l) {
      var d = toDate(l.at);
      if (d.getFullYear() !== year) return;
      if (l.type === 'temp') return; // 温度不算养护动作
      var k = dayKey(d);
      counts[k] = (counts[k] || 0) + 1;
      (typesByDay[k] = typesByDay[k] || []).push(l.type);
    });

    var max = 0;
    Object.keys(counts).forEach(function (k) { if (counts[k] > max) max = counts[k]; });

    var first = new Date(year, 0, 1);
    var last = new Date(year, 11, 31);
    // 周一为一周起点
    var start = new Date(first);
    var wd = (start.getDay() + 6) % 7;
    start.setDate(start.getDate() - wd);

    var weeks = [];
    var cursor = new Date(start);
    var todayKey = dayKey(n);

    while (cursor <= last) {
      var week = { days: [], month: null };
      for (var i = 0; i < 7; i += 1) {
        var inYear = cursor.getFullYear() === year;
        var k = dayKey(cursor);
        week.days.push({
          key: k,
          inYear: inYear,
          count: inYear ? (counts[k] || 0) : 0,
          types: inYear ? (typesByDay[k] || []) : [],
          isToday: k === todayKey,
          month: cursor.getMonth(),
          day: cursor.getDate()
        });
        if (i === 0) week.month = cursor.getMonth();
        cursor.setDate(cursor.getDate() + 1);
      }
      weeks.push(week);
    }

    var levelOf = function (c) {
      if (!c) return 0;
      if (max <= 1) return Math.min(4, c * 4);
      var ratio = c / max;
      if (ratio <= 0.25) return 1;
      if (ratio <= 0.5) return 2;
      if (ratio <= 0.75) return 3;
      return 4;
    };

    return { year: year, weeks: weeks, max: max, counts: counts, levelOf: levelOf };
  }

  function availableYears(logs, now) {
    var set = {};
    var n = now ? toDate(now) : new Date();
    set[n.getFullYear()] = true;
    logs.forEach(function (l) { set[toDate(l.at).getFullYear()] = true; });
    return Object.keys(set).map(Number).sort(function (a, b) { return b - a; });
  }

  /* ---------------- 温度序列 ---------------- */

  function dedupePoints(list) {
    var seen = {};
    var out = [];
    list.forEach(function (p) {
      var key = dayKey(p.at) + '|' + p.value;
      if (seen[key]) return;
      seen[key] = true;
      out.push(p);
    });
    return out;
  }

  function tempSeries(logs, plantId) {
    var list = logs.filter(function (l) {
      return l.type === 'temp' && typeof l.value === 'number' && !isNaN(l.value) &&
        (!plantId || plantId === 'all' || l.plantId === plantId);
    });
    var points = sortedByAt(list, true).map(function (l) {
      return { at: l.at, value: l.value };
    });
    // 地点温度会扇出成多株同名记录，全部植物视图需要去重，避免曲线出现重复点
    return (!plantId || plantId === 'all') ? dedupePoints(points) : points;
  }

  /* 按地点取温度序列：同一时刻同一温度只保留一条（扇出产物自动去重） */
  function tempSeriesByLocation(logs, locationId) {
    var list = logs.filter(function (l) {
      return l.type === 'temp' && typeof l.value === 'number' && !isNaN(l.value) &&
        l.locationId && (locationId === 'all' || l.locationId === locationId);
    });
    return dedupePoints(sortedByAt(list, true).map(function (l) {
      return { at: l.at, value: l.value };
    }));
  }

  function eventPoints(logs, type, plantId) {
    return sortedByAt(logs.filter(function (l) {
      return l.type === type && (!plantId || plantId === 'all' || l.plantId === plantId);
    }), true).map(function (l) {
      return { at: l.at, note: l.note || '', value: l.value };
    });
  }

  function eventPointsByPlantIds(logs, type, plantIds) {
    var map = {};
    (plantIds || []).forEach(function (id) { map[id] = true; });
    return sortedByAt(logs.filter(function (l) {
      return l.type === type && map[l.plantId];
    }), true).map(function (l) {
      return { at: l.at, note: l.note || '', value: l.value };
    });
  }

  /* ---------------- 地点聚合 ---------------- */

  function plantsInLocation(plants, locationId) {
    if (!locationId) return [];
    return plants.filter(function (p) { return p.locationId === locationId; });
  }

  function locationStats(location, plants, logs, now, envMap) {
    var n = now ? toDate(now) : new Date();
    var inLoc = plantsInLocation(plants, location.id).filter(function (p) { return !p.archived; });

    var temps = sortedByAt(logs.filter(function (l) {
      return l.type === 'temp' && l.locationId === location.id &&
        typeof l.value === 'number' && !isNaN(l.value);
    }), true);
    var lastTemp = temps.length ? temps[temps.length - 1] : null;

    var sources = {};
    temps.forEach(function (l) { if (l.sourceId) sources[l.sourceId] = true; });

    var dueNames = [];
    var waterDays = [];
    var lastWaterAt = null;
    var plantList = [];

    inLoc.forEach(function (p) {
      var s = plantStats(p, logs, n, envMap);
      plantList.push({ plant: p, stats: s });
      if (s.waterStatus === 'due' || s.waterStatus === 'overdue') dueNames.push(p.name);
      if (s.waterCount > 1) waterDays.push(s.avgWater);
      if (s.lastWaterAt && (!lastWaterAt || toDate(s.lastWaterAt) > toDate(lastWaterAt))) lastWaterAt = s.lastWaterAt;
    });

    return {
      locationId: location.id,
      plantCount: inLoc.length,
      plants: plantList,
      lastTempAt: lastTemp ? lastTemp.at : null,
      lastTempValue: lastTemp ? lastTemp.value : null,
      tempCount: Object.keys(sources).length || temps.length,
      dueWaterCount: dueNames.length,
      duePlantNames: dueNames,
      avgWater: waterDays.length ? round1(mean(waterDays)) : null,
      lastWaterAt: lastWaterAt
    };
  }

  /* 地点级浇水提醒：任一植物到期即提示，按涉及株数排序 */
  function locationDueList(locations, plants, logs, now, envMap) {
    var out = [];
    locations.forEach(function (loc) {
      var s = locationStats(loc, plants, logs, now, envMap);
      if (s.dueWaterCount > 0) {
        out.push({
          location: loc,
          plantCount: s.plantCount,
          dueCount: s.dueWaterCount,
          names: s.duePlantNames
        });
      }
    });
    return out.sort(function (a, b) { return b.dueCount - a.dueCount; });
  }

  /* ---------------- 月度趋势（总览柱状） ---------------- */

  function monthlyTrend(logs, months, now) {
    var n = now ? toDate(now) : new Date();
    var count = months || 6;
    var out = [];
    for (var i = count - 1; i >= 0; i -= 1) {
      var d = new Date(n.getFullYear(), n.getMonth() - i, 1);
      var key = d.getFullYear() + '-' + pad(d.getMonth() + 1);
      out.push({ key: key, label: (d.getMonth() + 1) + '月', water: 0, fertilize: 0, other: 0 });
    }
    var index = {};
    out.forEach(function (o) { index[o.key] = o; });

    logs.forEach(function (l) {
      var o = index[dayKey(l.at).slice(0, 7)];
      if (!o) return;
      if (l.type === 'water') o.water += 1;
      else if (l.type === 'fertilize') o.fertilize += 1;
      else if (l.type !== 'temp') o.other += 1;
    });

    return out;
  }

  /* ---------------- 地点每日环境 ---------------- */

  var SUN_LEVELS = {
    direct: { label: '直射', color: '#F59E0B' },
    glass: { label: '隔玻璃', color: '#FBBF24' },
    curtain: { label: '纱帘后', color: '#34D399' },
    diffuse: { label: '散射光', color: '#60A5FA' },
    shade: { label: '全阴', color: '#93A29D' },
    none: { label: '无光照', color: '#CBD5E1' }
  };

  var SUN_LEVEL_ORDER = ['direct', 'glass', 'curtain', 'diffuse', 'shade', 'none'];

  /* ---------------- 植物光照需求（与地点环境同口径） ---------------- */

  // 旧版本的四个中文档位 → 新的六档 key
  var LIGHT_ALIAS = {
    '全日照': 'direct',
    '明亮散射光': 'diffuse',
    '半阴': 'curtain',
    '耐阴': 'shade'
  };

  function normalizeLight(value) {
    if (typeof value !== 'string') return '';
    var raw = value.trim();
    if (!raw) return '';
    if (SUN_LEVELS[raw]) return raw;
    return LIGHT_ALIAS[raw] || '';
  }

  function lightLabel(value) {
    var key = normalizeLight(value);
    return key ? SUN_LEVELS[key].label : '';
  }

  function fmtHours(n) {
    return String(Math.round(Number(n) * 10) / 10);
  }

  /* 「隔玻璃 · 4–6 小时/天」，覆盖双向 / 仅最少 / 仅最多 / 相等 / 无时长 */
  function lightDemandText(plant) {
    if (!plant) return '';
    var label = lightLabel(plant.light);
    var min = typeof plant.lightHoursMin === 'number' && !isNaN(plant.lightHoursMin) ? plant.lightHoursMin : null;
    var max = typeof plant.lightHoursMax === 'number' && !isNaN(plant.lightHoursMax) ? plant.lightHoursMax : null;
    if (min !== null && max !== null && min > max) {
      var swap = min;
      min = max;
      max = swap;
    }

    var hours = '';
    if (min !== null && max !== null) {
      hours = (min === max)
        ? (fmtHours(min) + ' 小时/天')
        : (fmtHours(min) + '–' + fmtHours(max) + ' 小时/天');
    } else if (min !== null) {
      hours = '≥' + fmtHours(min) + ' 小时/天';
    } else if (max !== null) {
      hours = '≤' + fmtHours(max) + ' 小时/天';
    }

    if (label && hours) return label + ' · ' + hours;
    return label || hours;
  }

  /* 卡片用的紧凑版：「隔玻璃 4–6h」/「≥4h」/「≤6h」/「4h」/仅档位；都没有返回 '' */
  function lightShortText(plant) {
    if (!plant) return '';
    var label = lightLabel(plant.light);
    var min = typeof plant.lightHoursMin === 'number' && !isNaN(plant.lightHoursMin) ? plant.lightHoursMin : null;
    var max = typeof plant.lightHoursMax === 'number' && !isNaN(plant.lightHoursMax) ? plant.lightHoursMax : null;
    if (min !== null && max !== null && min > max) {
      var swap = min;
      min = max;
      max = swap;
    }

    var hours = '';
    if (min !== null && max !== null) {
      hours = (min === max)
        ? (fmtHours(min) + 'h')
        : (fmtHours(min) + '–' + fmtHours(max) + 'h');
    } else if (min !== null) {
      hours = '≥' + fmtHours(min) + 'h';
    } else if (max !== null) {
      hours = '≤' + fmtHours(max) + 'h';
    }

    if (label && hours) return label + ' ' + hours;
    return label || hours;
  }

  /* 两个 HH:mm 之间的小时数，end < start 视为跨零点 */
  function hoursBetween(start, end) {
    if (!start || !end) return 0;
    var s = String(start).split(':');
    var e = String(end).split(':');
    if (s.length < 2 || e.length < 2) return 0;
    var sm = parseInt(s[0], 10) * 60 + parseInt(s[1], 10);
    var em = parseInt(e[0], 10) * 60 + parseInt(e[1], 10);
    if (isNaN(sm) || isNaN(em)) return 0;
    var diff = em - sm;
    if (diff < 0) diff += 24 * 60;
    return Math.round((diff / 60) * 100) / 100;
  }

  function segmentHours(segments) {
    if (!segments || !segments.length) return 0;
    var total = 0;
    segments.forEach(function (seg) { total += hoursBetween(seg.start, seg.end); });
    return Math.round(total * 100) / 100;
  }

  /* 当天主光照类型：按各类型日晒段累计时长取最长者；旧数据用全天 level 兜底 */
  function dominantSunLevel(d) {
    if (!d) return '';
    var sums = {};
    var segs = d.segments || [];
    segs.forEach(function (seg) {
      var key = seg.level || d.level || '';
      if (!SUN_LEVELS[key]) return;
      sums[key] = (sums[key] || 0) + hoursBetween(seg.start, seg.end);
    });
    var validKeys = Object.keys(sums);
    if (validKeys.length) {
      var best = '';
      var bestHours = -1;
      SUN_LEVEL_ORDER.forEach(function (key) {
        if (sums[key] === undefined) return;
        if (sums[key] > bestHours) { bestHours = sums[key]; best = key; }
      });
      if (best) return best;
    }
    return d.level && SUN_LEVELS[d.level] ? d.level : '';
  }

  function sunHours(env) { return segmentHours(env && env.sunSegments); }
  function growHours(env) { return segmentHours(env && env.growSegments); }

  function envOfLocation(envs, locationId) {
    return (envs || []).filter(function (e) {
      return e && e.locationId === locationId && e.day;
    });
  }

  function envSeries(envs, locationId, opts) {
    var from = opts && opts.from ? opts.from : null;
    var to = opts && opts.to ? opts.to : null;
    return envOfLocation(envs, locationId).filter(function (e) {
      if (from && e.day < from) return false;
      if (to && e.day > to) return false;
      return true;
    }).sort(function (a, b) {
      return a.day < b.day ? -1 : a.day > b.day ? 1 : 0;
    }).map(function (e) {
      var high = typeof e.tempHigh === 'number' && !isNaN(e.tempHigh) ? e.tempHigh : null;
      var low = typeof e.tempLow === 'number' && !isNaN(e.tempLow) ? e.tempLow : null;
      var sunH = sunHours(e);
      var growH = growHours(e);
      return {
        day: e.day,
        high: high,
        low: low,
        diff: (high !== null && low !== null) ? round1(high - low) : null,
        sunH: sunH,
        growH: growH,
        level: dominantSunLevel({ segments: e.sunSegments || [], level: e.sunLevel || '' }),
        segments: e.sunSegments || [],
        growSegments: e.growSegments || [],
        note: e.note || ''
      };
    });
  }

  /* 多地点按天分别平均高低温（「全部」范围用）
   * - locationIds 为空/缺省时覆盖全部地点
   * - 某天只有部分地点有记录时，只用有值的地点参与平均
   * - 单边缺失（只填高温或只填低温）时只算存在的一侧
   */
  function envSeriesAveraged(envs, locationIds, opts) {
    var idSet = null;
    if (locationIds && locationIds.length) {
      idSet = {};
      locationIds.forEach(function (id) { idSet[id] = true; });
    }

    var from = opts && opts.from ? opts.from : null;
    var to = opts && opts.to ? opts.to : null;

    var byDay = {};
    (envs || []).forEach(function (e) {
      if (!e || !e.day) return;
      if (idSet && !idSet[e.locationId]) return;
      if (from && e.day < from) return;
      if (to && e.day > to) return;

      var bucket = byDay[e.day];
      if (!bucket) {
        bucket = byDay[e.day] = { day: e.day, highs: [], lows: [], locs: {} };
      }
      if (typeof e.tempHigh === 'number' && !isNaN(e.tempHigh)) bucket.highs.push(e.tempHigh);
      if (typeof e.tempLow === 'number' && !isNaN(e.tempLow)) bucket.lows.push(e.tempLow);
      bucket.locs[e.locationId] = true;
    });

    return Object.keys(byDay).sort().map(function (day) {
      var b = byDay[day];
      var high = b.highs.length ? round1(mean(b.highs)) : null;
      var low = b.lows.length ? round1(mean(b.lows)) : null;
      return {
        day: day,
        high: high,
        low: low,
        diff: (high !== null && low !== null) ? round1(high - low) : null,
        placeCount: Object.keys(b.locs).length
      };
    });
  }

  function envLatest(envs, locationId) {
    var list = envOfLocation(envs, locationId).slice().sort(function (a, b) {
      return a.day < b.day ? 1 : a.day > b.day ? -1 : 0;
    });
    return list[0] || null;
  }

  function plantEnv(plant, envs, locations) {
    var loc = null;
    (locations || []).forEach(function (l) { if (plant && l.id === plant.locationId) loc = l; });
    if (!loc) return { location: null, latest: null, series: [] };
    return {
      location: loc,
      latest: envLatest(envs, loc.id),
      series: envSeries(envs, loc.id)
    };
  }

  function envLevelDistribution(envs, locationId, opts) {
    var series = envSeries(envs, locationId, opts);
    var counts = {};
    Object.keys(SUN_LEVELS).forEach(function (k) { counts[k] = 0; });
    var total = 0;
    var growDays = 0;
    series.forEach(function (d) {
      var level = dominantSunLevel(d);
      if (level && counts[level] !== undefined) {
        counts[level] += 1;
        total += 1;
        if (growHours(d) > 0) growDays += 1;
      }
    });
    return {
      total: total,
      items: SUN_LEVEL_ORDER.map(function (k) {
        return {
          key: k,
          label: SUN_LEVELS[k].label,
          color: SUN_LEVELS[k].color,
          count: counts[k],
          pct: total ? Math.round((counts[k] / total) * 1000) / 10 : 0
        };
      }).filter(function (it) { return it.count > 0; }),
      grow: { days: growDays, noDays: Math.max(0, total - growDays) }
    };
  }

  /* 月历格子：周一为每周起点，固定 42 格 */
  function envMonthCells(envs, locationId, year, month) {
    var map = {};
    envSeries(envs, locationId).forEach(function (d) { map[d.day] = d; });

    var startOffset = (new Date(year, month - 1, 1).getDay() + 6) % 7;
    var cursor = new Date(year, month - 1, 1 - startOffset);
    var cells = [];
    for (var i = 0; i < 42; i += 1) {
      var key = dayKey(cursor);
      var inMonth = cursor.getFullYear() === year && cursor.getMonth() === month - 1;
      var hit = map[key];
      cells.push({
        day: key,
        dayNum: cursor.getDate(),
        inMonth: inMonth,
        high: hit ? hit.high : null,
        low: hit ? hit.low : null,
        sunH: hit ? hit.sunH : 0,
        growH: hit ? hit.growH : 0,
        level: hit ? hit.level : '',
        segments: hit ? hit.segments : [],
        hasGrow: !!(hit && hit.growH > 0)
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    return { cells: cells, year: year, month: month };
  }

  function envSummary(envs, locationId, days, now) {
    var n = now ? toDate(now) : new Date();
    var from = null;
    if (days) {
      var start = new Date(n.getFullYear(), n.getMonth(), n.getDate() - (days - 1));
      from = dayKey(start);
    }
    var series = envSeries(envs, locationId, { from: from });
    var highs = [];
    var lows = [];
    var suns = [];
    var diffSum = 0;
    var diffCount = 0;
    var growDays = 0;

    series.forEach(function (d) {
      if (d.high !== null) highs.push(d.high);
      if (d.low !== null) lows.push(d.low);
      if (d.high !== null && d.low !== null) { diffSum += d.high - d.low; diffCount += 1; }
      suns.push(d.sunH);
      if (d.growH > 0) growDays += 1;
    });

    return {
      days: series.length,
      avgHigh: highs.length ? round1(mean(highs)) : null,
      avgLow: lows.length ? round1(mean(lows)) : null,
      avgDiff: diffCount ? round1(diffSum / diffCount) : null,
      avgSunH: suns.length ? round1(mean(suns)) : null,
      growDays: growDays
    };
  }

  function formatSegments(segments) {
    if (!segments || !segments.length) return '';
    return segments.map(function (s) { return s.start + '–' + s.end; }).join(' / ');
  }

  /* ---------------- 记忆化 ---------------- */

  var cache = { key: '', store: {} };

  function memo(version, name, fn) {
    if (cache.key !== version) { cache = { key: version, store: {} }; }
    if (!Object.prototype.hasOwnProperty.call(cache.store, name)) {
      cache.store[name] = fn();
    }
    return cache.store[name];
  }

  global.PJStats = {
    TYPES: TYPES,
    dayKey: dayKey,
    fmtDate: fmtDate,
    fmtDateTime: fmtDateTime,
    relativeDay: relativeDay,
    daysBetween: daysBetween,
    byPlant: byPlant,
    sortedByAt: sortedByAt,
    lastOf: lastOf,
    latestEnvMap: latestEnvMap,
    plantTemp: plantTemp,
    TEMP_COMFORT_DEFAULT: TEMP_COMFORT_DEFAULT,
    tempComfortOf: tempComfortOf,
    tempLevelOf: tempLevelOf,
    tempSeasonOf: tempSeasonOf,
    tempComfortStatus: tempComfortStatus,
    resolveCycle: resolveCycle,
    plantStats: plantStats,
    intervalSeries: intervalSeries,
    overview: overview,
    heatmap: heatmap,
    availableYears: availableYears,
    SUN_LEVELS: SUN_LEVELS,
    SUN_LEVEL_ORDER: SUN_LEVEL_ORDER,
    LIGHT_ALIAS: LIGHT_ALIAS,
    normalizeLight: normalizeLight,
    lightLabel: lightLabel,
    lightDemandText: lightDemandText,
    lightShortText: lightShortText,
    hoursBetween: hoursBetween,
    segmentHours: segmentHours,
    sunHours: sunHours,
    growHours: growHours,
    envOfLocation: envOfLocation,
    envSeries: envSeries,
    envSeriesAveraged: envSeriesAveraged,
    envLatest: envLatest,
    plantEnv: plantEnv,
    envLevelDistribution: envLevelDistribution,
    envMonthCells: envMonthCells,
    envSummary: envSummary,
    formatSegments: formatSegments,
    tempSeries: tempSeries,
    tempSeriesByLocation: tempSeriesByLocation,
    eventPoints: eventPoints,
    eventPointsByPlantIds: eventPointsByPlantIds,
    plantsInLocation: plantsInLocation,
    locationStats: locationStats,
    locationDueList: locationDueList,
    monthlyTrend: monthlyTrend,
    mean: mean,
    median: median,
    round1: round1,
    memo: memo
  };
})(window);
