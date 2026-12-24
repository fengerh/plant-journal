/* charts.js —— ECharts 封装：间隔趋势图、温度与养护事件图
 * 暴露 window.PJCharts
 */
(function (global) {
  'use strict';

  var ecLoading = false;
  var ecFailed = false;
  var ecTimer = null;
  var ecWaiters = [];
  var renderQueue = {};
  var instances = {};
  var observers = {};
  var resizeFrame = null;

  var FONT = "'Poppins','Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif";
  var TITLE_COLOR = '#1A2B27';
  var AXIS_COLOR = '#93A29D';
  var SPLIT_COLOR = '#EEF3F1';
  var TEXT_COLOR = '#5B6B66';
  var TITLE_SIZE = 13;
  var LEGEND_SIZE = 11.5;
  var AXIS_SIZE = 11;

  // ECharts 约 1MB，首屏不加载；真正用到图表时才按需注入，空闲时再预加载
  function ec() { return global.echarts || null; }

  function linearGradient(x1, y1, x2, y2, stops) {
    var E = ec();
    return new E.graphic.LinearGradient(x1, y1, x2, y2, stops);
  }

  function clearEcTimer() {
    if (ecTimer) { clearTimeout(ecTimer); ecTimer = null; }
  }

  function showChartLoading(id) {
    var el = document.getElementById(id);
    if (!el || instances[id]) return;
    el.textContent = '';
    var box = document.createElement('div');
    box.className = 'chart-empty';
    box.textContent = '图表加载中…';
    el.appendChild(box);
  }

  function handleEchartsFail(msg) {
    clearEcTimer();
    ecAttempt += 1;
    ecFailed = true;
    ecLoading = false;
    var waiters = ecWaiters; ecWaiters = [];
    var queue = renderQueue; renderQueue = {};
    var ids = Object.keys(queue);
    waiters.forEach(function (fn) { try { fn(false); } catch (e) { /* noop */ } });
    ids.forEach(function (id) {
      emptyInto(id, msg || '图表组件加载失败，请检查网络后刷新重试。');
    });
  }

  var ecSources = ['vendor/echarts.min.js?v=20261224.2144', 'vendor/echarts.min.js'];
  var ecAttempt = 0;

  function flushEchartsQueue() {
    clearEcTimer();
    ecLoading = false;
    ecFailed = false;
    var waiters = ecWaiters; ecWaiters = [];
    var queue = renderQueue; renderQueue = {};
    waiters.forEach(function (fn) { try { fn(true); } catch (e) { /* noop */ } });
    Object.keys(queue).forEach(function (id) {
      var item = queue[id];
      try { item.fn.apply(null, item.args); } catch (err) {
        console.error('[PJ] 图表渲染失败', err);
        emptyInto(id, '图表渲染失败，请刷新重试。');
      }
    });
    resizeAll();
  }

  function ensureEcharts(cb) {
    if (ec()) { if (typeof cb === 'function') cb(true); return; }
    if (typeof cb === 'function') ecWaiters.push(cb);
    if (ecLoading) return;
    // 上次失败后再次进入图表入口时允许重新尝试加载
    ecFailed = false;
    ecLoading = true;
    ecAttempt += 1;
    var attempt = ecAttempt;
    var srcIdx = 0;

    function tryNextSource() {
      if (attempt !== ecAttempt) return;
      if (srcIdx >= ecSources.length) {
        console.error('[PJ] 图表库加载失败，请确认站点里有 vendor/echarts.min.js');
        handleEchartsFail('图表组件加载失败，请检查网络后刷新重试。');
        return;
      }
      var src = ecSources[srcIdx];
      srcIdx += 1;
      var script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = function () {
        if (attempt !== ecAttempt) return;
        if (ec()) { flushEchartsQueue(); return; }
        // 加载到的不是有效脚本（例如 404 页面），换下一个地址再试
        console.warn('[PJ] 图表库脚本无效，尝试下一个地址：', src);
        tryNextSource();
      };
      script.onerror = function () {
        if (attempt !== ecAttempt) return;
        console.warn('[PJ] 图表库脚本加载失败，尝试下一个地址：', src);
        tryNextSource();
      };
      (document.head || document.documentElement).appendChild(script);
    }

    tryNextSource();
    // 网络卡住时既不成功也不报错：超时后明确提示，并允许之后再重试
    clearEcTimer();
    ecTimer = setTimeout(function () {
      if (attempt !== ecAttempt) return;
      handleEchartsFail('图表组件加载超时，请检查网络后刷新重试。');
    }, 15000);
  }

  // 包装所有图表入口：ECharts 未就绪时按容器 id 入队（后一次覆盖前一次），加载完自动补渲染
  function withEcharts(fn) {
    return function () {
      var args = arguments;
      if (ec()) return fn.apply(null, args);
      var id = args[0];
      renderQueue[id] = { fn: fn, args: args };
      showChartLoading(id);
      ensureEcharts();
    };
  }

  function init(id) {
    var E = ec();
    if (!E) return null;
    if (instances[id]) return instances[id];
    var el = document.getElementById(id);
    if (!el) return null;
    var chart = E.init(el, null, { renderer: 'canvas' });
    instances[id] = chart;
    if (global.ResizeObserver) {
      var ro = new ResizeObserver(function () {
        if (resizeFrame) cancelAnimationFrame(resizeFrame);
        resizeFrame = requestAnimationFrame(function () { resizeAll(); });
      });
      ro.observe(el);
      observers[id] = ro;
    }
    return chart;
  }

  function dispose(id) {
    if (instances[id]) {
      try { instances[id].dispose(); } catch (e) { /* noop */ }
      delete instances[id];
    }
  }

  function emptyInto(id, text) {
    dispose(id);
    var el = document.getElementById(id);
    if (!el) return;
    el.textContent = '';
    var box = document.createElement('div');
    box.className = 'chart-empty';
    box.textContent = text;
    el.appendChild(box);
  }

  function clearEmpty(id) {
    var el = document.getElementById(id);
    if (!el) return;
    var box = el.querySelector('.chart-empty');
    if (box) el.removeChild(box);
  }

  function fmtDay(v) {
    var d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function hexA(hex, alpha) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    var r = parseInt(h.slice(0, 2), 16);
    var g = parseInt(h.slice(2, 4), 16);
    var b = parseInt(h.slice(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + alpha + ')';
  }

  /* ---------------- 间隔趋势 ----------------
   * data: { series: [{ name, color, points: [{at, gap}] }], avg: { value, color, label } | null, windowDays }
   * 全历史数据完整画入图中，windowDays 只决定初始可见窗口；用户可拖动滑块/缩放查看任意区间
   */
  function intervalZoomFor(series, windowDays) {
    var times = [];
    var minT = Infinity;
    var maxT = -Infinity;
    series.forEach(function (s) {
      (s.points || []).forEach(function (p) {
        var t = new Date(p.at).getTime();
        if (isNaN(t)) return;
        times.push(t);
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
      });
    });
    var win = Number(windowDays);
    if (!times.length || !win || win <= 0) return null;
    var span = win * 86400000;
    if (maxT - minT <= span) return null;

    // 默认窗口与地点环境的「近 N 天」对齐（以今天为右端）；若其中没有点，则退回到最后一条数据
    var now = new Date();
    var todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
    var endValue = Math.max(maxT, todayEnd);
    var startValue = endValue - span;
    if (!times.some(function (t) { return t >= startValue && t <= endValue; })) {
      endValue = maxT;
      startValue = maxT - span;
    }
    if (startValue <= minT) return null;

    return [
      {
        type: 'inside',
        xAxisIndex: 0,
        filterMode: 'none',
        startValue: startValue,
        endValue: endValue,
        zoomOnMouseWheel: false,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: true,
        throttle: 50
      },
      {
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        startValue: startValue,
        endValue: endValue,
        bottom: 8,
        height: 22,
        borderColor: 'transparent',
        backgroundColor: '#F1F5F3',
        fillerColor: 'rgba(37,99,235,0.14)',
        handleSize: '90%',
        handleStyle: { color: '#FFFFFF', borderColor: '#B8C9C4' },
        moveHandleSize: 0,
        showDetail: true,
        labelFormatter: function (val) { return fmtDay(val); },
        textStyle: { color: AXIS_COLOR, fontSize: 10 }
      }
    ];
  }

  function renderInterval(id, data) {
    var el = document.getElementById(id);
    if (!el) return;
    var hasPoint = data && data.series && data.series.some(function (s) { return s.points.length > 0; });
    if (!hasPoint) {
      el.classList.remove('is-pannable');
      emptyInto(id, '还没有足够的记录：同一株植物至少需要两次浇水才能算出间隔。');
      return;
    }
    clearEmpty(id);
    var chart = init(id);
    if (!chart) return;
    var zoom = intervalZoomFor(data.series, data && data.windowDays);
    el.classList.toggle('is-pannable', !!zoom);

    var series = data.series.filter(function (s) { return s.points.length > 0; }).map(function (s, i) {
      var item = {
        name: s.name,
        type: 'line',
        smooth: 0.32,
        symbol: 'circle',
        symbolSize: s.points.length > 80 ? 4 : 6,
        showSymbol: !!zoom || s.points.length <= 40,
        connectNulls: true,
        lineStyle: { width: 2.4, color: s.color },
        itemStyle: { color: s.color, borderColor: '#FFFFFF', borderWidth: 1.5 },
        areaStyle: data.series.length === 1 ? {
          color: linearGradient(0, 0, 0, 1, [
            { offset: 0, color: hexA(s.color, 0.22) },
            { offset: 1, color: hexA(s.color, 0.01) }
          ])
        } : undefined,
        data: s.points.map(function (p) { return [p.at, p.gap]; })
      };
      if (i === 0 && data.avg && data.avg.value) {
        item.markLine = {
          silent: true,
          symbol: 'none',
          label: {
            formatter: data.avg.label || ('平均 ' + data.avg.value + ' 天'),
            color: s.color,
            fontSize: 11,
            position: 'insideEndTop'
          },
          lineStyle: { color: hexA(s.color, 0.45), type: 'dashed', width: 1.4 },
          data: [{ yAxis: data.avg.value }]
        };
      }
      return item;
    });

    chart.setOption({
      animationDuration: 520,
      textStyle: { fontFamily: FONT, color: TEXT_COLOR },
      grid: { left: 46, right: 24, top: 36, bottom: zoom ? 64 : 34 },
      dataZoom: zoom || null,
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(15,26,23,0.94)',
        borderWidth: 0,
        textStyle: { color: '#EAF6F2', fontSize: 12 },
        formatter: function (params) {
          if (!params || !params.length) return '';
          var lines = [fmtDay(params[0].axisValue)];
          params.forEach(function (p) {
            if (p.value && p.value[1] != null) lines.push(p.marker + p.seriesName + ' ' + p.value[1] + ' 天');
          });
          return lines.join('<br/>');
        }
      },
      legend: {
        top: 0,
        right: 0,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: TEXT_COLOR, fontSize: 11.5 },
        type: 'scroll'
      },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
        axisTick: { show: false },
        axisLabel: { color: AXIS_COLOR, fontSize: 11, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: {
        type: 'value',
        name: '天',
        nameTextStyle: { color: AXIS_COLOR, fontSize: 11 },
        axisLabel: { color: AXIS_COLOR, fontSize: 11 },
        splitLine: { lineStyle: { color: SPLIT_COLOR } },
        minInterval: 1
      },
      series: series
    }, true);
  }

  /* ---------------- 温度 + 养护事件 ----------------
   * data: { temps: [{at, value}], water: [{at}], fert: [{at}] }
   */
  function renderTemp(id, data) {
    var el = document.getElementById(id);
    if (!el) return;
    if (!data || !data.temps.length) {
      emptyInto(id, '还没有温度记录。记一笔「温度」后，这里会画出温度曲线并叠加浇水、施肥时点。');
      return;
    }
    clearEmpty(id);
    var chart = init(id);
    if (!chart) return;

    var series = [{
      name: '温度 °C',
      type: 'line',
      smooth: 0.3,
      symbol: 'circle',
      symbolSize: data.temps.length > 60 ? 3 : 5,
      showSymbol: data.temps.length <= 60,
      lineStyle: { width: 2.4, color: '#DC2626' },
      itemStyle: { color: '#DC2626', borderColor: '#FFFFFF', borderWidth: 1.2 },
      areaStyle: {
        color: linearGradient(0, 0, 0, 1, [
          { offset: 0, color: 'rgba(220,38,38,0.18)' },
          { offset: 1, color: 'rgba(220,38,38,0.01)' }
        ])
      },
      data: data.temps.map(function (p) { return [p.at, p.value]; })
    }];

    if (data.water && data.water.length) {
      series.push({
        name: '浇水',
        type: 'scatter',
        yAxisIndex: 1,
        symbol: 'circle',
        symbolSize: 9,
        itemStyle: { color: '#2563EB', shadowBlur: 8, shadowColor: 'rgba(37,99,235,0.4)' },
        data: data.water.map(function (p) { return [p.at, 2]; })
      });
    }

    if (data.fert && data.fert.length) {
      series.push({
        name: '施肥',
        type: 'scatter',
        yAxisIndex: 1,
        symbol: 'diamond',
        symbolSize: 10,
        itemStyle: { color: '#F59E0B', shadowBlur: 8, shadowColor: 'rgba(245,158,11,0.4)' },
        data: data.fert.map(function (p) { return [p.at, 7]; })
      });
    }

    chart.setOption({
      animationDuration: 520,
      textStyle: { fontFamily: FONT, color: TEXT_COLOR },
      grid: { left: 46, right: 24, top: 36, bottom: 34 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(15,26,23,0.94)',
        borderWidth: 0,
        textStyle: { color: '#EAF6F2', fontSize: 12 },
        formatter: function (params) {
          if (!params || !params.length) return '';
          var lines = [fmtDay(params[0].axisValue)];
          params.forEach(function (p) {
            if (p.seriesName === '温度 °C') {
              if (p.value && p.value[1] != null) lines.push(p.marker + '温度 ' + p.value[1] + ' °C');
            } else {
              lines.push(p.marker + p.seriesName + '记录');
            }
          });
          return lines.join('<br/>');
        }
      },
      legend: {
        top: 0,
        right: 0,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: TEXT_COLOR, fontSize: 11.5 }
      },
      xAxis: {
        type: 'time',
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
        axisTick: { show: false },
        axisLabel: { color: AXIS_COLOR, fontSize: 11, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: [
        {
          type: 'value',
          name: '°C',
          nameTextStyle: { color: AXIS_COLOR, fontSize: 11 },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 },
          splitLine: { lineStyle: { color: SPLIT_COLOR } },
          scale: true
        },
        { type: 'value', min: 0, max: 10, show: false }
      ],
      series: series
    }, true);
  }

  /* ---------------- 日轴图表：可按住左右拖动平移 ----------------
   * days 为该地点的完整历史，windowDays 为初始可见窗口天数；
   * 历史比窗口长时启用 inside dataZoom（锁窗口只平移），否则全部显示不启用
   */
  var PAN_WINDOW = 30;   // windowDays 未传时的兜底窗口

  function panZoomFor(days, windowDays) {
    var n = days ? days.length : 0;
    var win = windowDays === undefined ? PAN_WINDOW : Number(windowDays);
    if (!win || win <= 0 || n <= win) return null;
    return [{
      type: 'inside',
      xAxisIndex: 0,
      startValue: n - win,
      endValue: n - 1,
      zoomLock: true,             // 锁住窗口大小：只平移，不缩放
      zoomOnMouseWheel: false,
      moveOnMouseMove: true,
      moveOnMouseWheel: false,
      preventDefaultMouseMove: true,
      throttle: 50
    }];
  }

  /* 图表顶部范围文本 / 平移时同步可见范围标题 */
  function rangeDayText(day) {
    return String(day || '').replace(/-/g, '/');
  }

  function rangeTitleText(days) {
    if (!days || !days.length) return '';
    var first = days[0] && days[0].day;
    var last = days[days.length - 1] && days[days.length - 1].day;
    if (!first || !last) return '';
    if (first === last) return rangeDayText(first) + ' · 共 1 天';
    return rangeDayText(first) + ' – ' + rangeDayText(last) + ' · 共 ' + days.length + ' 天';
  }

  function titleOption(text) {
    return {
      show: !!text,
      text: text || '',
      left: 'center',
      top: 2,
      textStyle: { fontFamily: FONT, fontSize: TITLE_SIZE, fontWeight: 600, color: TITLE_COLOR }
    };
  }

  function bindVisibleRangeTitle(chart, days) {
    chart.off('datazoom');
    if (!days || days.length <= 1) return;
    chart.on('datazoom', function () {
      try {
        var opt = chart.getOption() || {};
        var dz = (opt.dataZoom || [])[0];
        if (!dz) return;
        var s = Number(dz.startValue);
        var e = Number(dz.endValue);
        if (!isFinite(s)) s = 0;
        if (!isFinite(e)) e = days.length - 1;
        s = Math.max(0, Math.min(days.length - 1, Math.round(s)));
        e = Math.max(s, Math.min(days.length - 1, Math.round(e)));
        chart.setOption({ title: titleOption(rangeTitleText(days.slice(s, e + 1))) });
      } catch (err) { /* noop */ }
    });
  }

  /* ---------------- 每日环境：高低温 + 温差带 + 浇水/施肥时点 ----------------
   * data: { days: [{ day, high, low, diff, sunH }], city: [{ day, high, low, weather }], water: [{ idx }], fert: [{ idx }], windowDays }
   */
  function renderEnvTemp(id, data) {
    var el = document.getElementById(id);
    if (!el) return;
    var days = (data && data.days) || [];
    var city = (data && data.city) || [];
    var water = (data && data.water) || [];
    var fert = (data && data.fert) || [];
    var hasTemp = days.some(function (d) { return d.high !== null || d.low !== null; });
    var hasCity = city.some(function (c) { return c && (c.high !== null || c.low !== null); });
    if (!hasTemp && !hasCity && !water.length && !fert.length) {
      el.classList.remove('is-pannable');
      emptyInto(id, '这个地点还没有高低温记录。点「记环境」填上当天最高/最低温，这里就会画出温度区间与浇水/施肥时点。');
      return;
    }
    clearEmpty(id);
    var chart = init(id);
    if (!chart) return;
    var pz = panZoomFor(days, data && data.windowDays);
    el.classList.toggle('is-pannable', !!pz);
    var rangeText = (data && data.rangeText) || rangeTitleText(days);

    var labels = days.map(function (d) { return shortDay(d.day); });
    var lows = days.map(function (d) { return d.low; });
    var bands = days.map(function (d) {
      if (d.high === null || d.low === null) return null;
      return Math.round((d.high - d.low) * 10) / 10;
    });
    var highs = days.map(function (d) { return d.high; });
    // 城市当天均温 =（最高温 + 最低温）/ 2，只有一边时取有值的一边
    var cityMeans = city.map(function (c) {
      if (!c) return null;
      var h = c.high !== null && c.high !== undefined && !isNaN(c.high) ? Number(c.high) : null;
      var l = c.low !== null && c.low !== undefined && !isNaN(c.low) ? Number(c.low) : null;
      if (h === null && l === null) return null;
      if (h !== null && l !== null) return Math.round((h + l) / 2 * 10) / 10;
      return h !== null ? h : l;
    });
    hasCity = cityMeans.some(function (v) { return v !== null; });

    // 左右两侧温度刻度共用同一套范围（取温度数据的最小/最大值并留一点上下余量）；
    // 城市均温也要算进范围，否则勾选叠加后超出观测高/低温的点会被坐标轴裁掉显示不全
    var tempVals = [];
    lows.concat(highs, cityMeans).forEach(function (v) {
      if (v !== null && v !== undefined && !isNaN(v)) tempVals.push(Number(v));
    });
    var tempMin = 0;
    var tempMax = 1;
    if (tempVals.length) {
      var tLo = Math.min.apply(null, tempVals);
      var tHi = Math.max.apply(null, tempVals);
      var tPad = Math.max(1, Math.ceil((tHi - tLo) * 0.1));
      tempMin = Math.floor(tLo - tPad);
      tempMax = Math.ceil(tHi + tPad);
    }

    var waterSet = {};
    var waterData = water.map(function (p) {
      waterSet[p.idx] = true;
      return [p.idx, 2];
    });
    var fertSet = {};
    var fertData = fert.map(function (p) {
      fertSet[p.idx] = true;
      return [p.idx, 7];
    });
    var legendData = ['最低温', '最高温'];
    if (hasCity) legendData.push('城市均温');
    if (waterData.length) legendData.push('浇水');
    if (fertData.length) legendData.push('施肥');

    var series = [
      {
        name: '最低温',
        type: 'line',
        stack: 'band',
        smooth: 0.25,
        symbol: 'circle',
        symbolSize: 5,
        showSymbol: days.length <= 40,
        connectNulls: false,
        lineStyle: { width: 2, color: '#2563EB' },
        itemStyle: { color: '#2563EB', borderColor: '#FFFFFF', borderWidth: 1.2 },
        areaStyle: {
          color: linearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(37,99,235,0.16)' },
            { offset: 1, color: 'rgba(37,99,235,0.02)' }
          ])
        },
        data: lows
      },
      {
        name: '温差带',
        type: 'line',
        stack: 'band',
        symbol: 'none',
        lineStyle: { width: 0, opacity: 0 },
        areaStyle: {
          color: linearGradient(0, 0, 0, 1, [
            { offset: 0, color: 'rgba(245,158,11,0.34)' },
            { offset: 1, color: 'rgba(245,158,11,0.10)' }
          ])
        },
        silent: true,
        data: bands,
        z: 1
      },
      {
        name: '最高温',
        type: 'line',
        smooth: 0.25,
        symbol: 'circle',
        symbolSize: 5,
        showSymbol: days.length <= 40,
        connectNulls: false,
        lineStyle: { width: 2.2, color: '#DC2626' },
        itemStyle: { color: '#DC2626', borderColor: '#FFFFFF', borderWidth: 1.2 },
        data: highs,
        z: 3
      }
    ];

    if (hasCity) {
      series.push({
        name: '城市均温',
        type: 'line',
        smooth: 0.25,
        symbol: 'none',
        connectNulls: false,
        lineStyle: { width: 1.8, color: '#5DC9A8', type: 'dashed', opacity: 0.85 },
        itemStyle: { color: '#5DC9A8' },
        data: cityMeans,
        z: 2
      });
    }

    if (waterData.length) {
      series.push({
        name: '浇水',
        type: 'scatter',
        yAxisIndex: 2,
        symbol: 'circle',
        symbolSize: 10,
        itemStyle: { color: '#2563EB', shadowBlur: 8, shadowColor: 'rgba(37,99,235,0.45)' },
        data: waterData,
        z: 5
      });
    }
    if (fertData.length) {
      series.push({
        name: '施肥',
        type: 'scatter',
        yAxisIndex: 2,
        symbol: 'diamond',
        symbolSize: 11,
        itemStyle: { color: '#F59E0B', shadowBlur: 8, shadowColor: 'rgba(245,158,11,0.45)' },
        data: fertData,
        z: 6
      });
    }

    chart.setOption({
      animationDuration: 520,
      textStyle: { fontFamily: FONT, color: TEXT_COLOR },
      title: titleOption(rangeText),
      grid: { left: 46, right: 46, top: 56, bottom: 48 },
      legend: {
        bottom: 0,
        left: 'center',
        orient: 'horizontal',
        itemGap: 12,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: TEXT_COLOR, fontSize: LEGEND_SIZE },
        data: legendData
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(15,26,23,0.94)',
        borderWidth: 0,
        textStyle: { color: '#EAF6F2', fontSize: 12 },
        formatter: function (params) {
          if (!params || !params.length) return '';
          var i = params[0].dataIndex;
          // 只有事件点、没有温度线时，散点的 dataIndex 是点序号；用轴标签校正
          var axisIdx = labels.indexOf(params[0].axisValue);
          if (axisIdx >= 0) i = axisIdx;
          var d = days[i] || {};
          var lines = [d.day || ''];
          if (d.low !== null && d.low !== undefined) lines.push('最低 ' + d.low + ' °C');
          if (d.high !== null && d.high !== undefined) lines.push('最高 ' + d.high + ' °C');
          if (d.diff !== null && d.diff !== undefined) lines.push('日较差 ' + d.diff + ' °C');
          if (d.sunH) lines.push('日晒 ' + d.sunH + ' h');
          var c = city[i];
          var cMean = cityMeans[i];
          if (c && cMean !== null && cMean !== undefined) {
            lines.push('城市均温 ' + cMean + ' °C');
            if (c.weather) lines.push('天气 ' + c.weather);
            if (d.high !== null && d.high !== undefined) {
              lines.push('较城市均温 ' + (Math.round((d.high - cMean) * 10) / 10) + ' °C');
            }
          }
          if (waterSet[i]) lines.push('💧 这天浇过水');
          if (fertSet[i]) lines.push('🌱 这天施过肥');
          return lines.join('<br/>');
        }
      },
      dataZoom: pz || null,
      xAxis: {
        type: 'category',
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
        axisTick: { show: false },
        axisLabel: { color: AXIS_COLOR, fontSize: 11, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: [
        {
          type: 'value',
          name: '°C',
          min: tempMin,
          max: tempMax,
          nameTextStyle: { color: AXIS_COLOR, fontSize: 11 },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 },
          splitLine: { lineStyle: { color: SPLIT_COLOR } }
        },
        {
          type: 'value',
          position: 'right',
          min: tempMin,
          max: tempMax,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 },
          splitLine: { show: false }
        },
        { type: 'value', min: 0, max: 10, show: false }
      ],
      series: series
    }, true);
    if (pz) bindVisibleRangeTitle(chart, days);
  }

  /* ---------------- 每日环境：日晒 / 补光时长 ---------------- */
  function renderSunTrend(id, data) {
    var el = document.getElementById(id);
    if (!el) return;
    var days = (data && data.days) || [];
    var hasValue = days.some(function (d) {
      return (d.segments && d.segments.length) || (d.growSegments && d.growSegments.length);
    });
    if (!hasValue) {
      el.classList.remove('is-pannable');
      emptyInto(id, '这个地点还没有日晒或补光时段记录。填上时段后，这里会按日期画出每天的光照时间带。');
      return;
    }
    clearEmpty(id);
    var chart = init(id);
    if (!chart) return;
    var pz = panZoomFor(days, data && data.windowDays);
    el.classList.toggle('is-pannable', !!pz);
    var rangeText = (data && data.rangeText) || rangeTitleText(days);

    var labels = days.map(function (d) { return shortDay(d.day); });

    // 条宽按当前可见窗口天数自适应：可见天数 = 初始窗口（早于完整历史时）或全部天数；
    // 每条占自己日期槽位的约 62%，限制在 2~40px，避免近 7 天过细留白、近 90 天拥挤重叠
    var win = Number(data && data.windowDays) || 0;
    var visibleCount = (win > 0 && win < days.length) ? win : days.length;

    function calcBandWidth(w) {
      var slot = w / Math.max(visibleCount, 1);
      return Math.max(2, Math.min(40, Math.round(slot * 0.62 * 10) / 10));
    }

    function hourOf(t) {
      if (typeof t !== 'string' || !/^\d{1,2}:\d{2}$/.test(t)) return null;
      var p = t.split(':');
      var h = Number(p[0]);
      var m = Number(p[1]);
      if (isNaN(h) || isNaN(m) || h > 24 || m > 59) return null;
      return h + m / 60;
    }

    function bandsOf(seg) {
      var a = hourOf(seg.start);
      var b = hourOf(seg.end);
      if (a === null || b === null || a === b) return [];
      if (b < a) {
        var split = [];
        if (a < 24) split.push([a, 24]);
        if (b > 0) split.push([0, b]);
        return split;
      }
      return [[a, b]];
    }

    function collectItems(type) {
      var out = [];
      days.forEach(function (d, di) {
        var segs = type === 'grow' ? (d.growSegments || []) : (d.segments || []);
        segs.forEach(function (seg) {
          var lv = seg.level || d.level || '';
          if (type !== 'grow' && (lv || 'none') !== type) return;
          bandsOf(seg).forEach(function (band) {
            out.push({
              value: [di, band[0], band[1]],
              day: d.day,
              start: seg.start,
              end: seg.end,
              hours: Math.round((band[1] - band[0]) * 10) / 10,
              label: type === 'grow' ? '补光灯' : (ST_LEVEL_LABEL[lv] || '无光照')
            });
          });
        });
      });
      return out;
    }

    var hourMin = 24;
    var hourMax = 0;
    days.forEach(function (d) {
      (d.segments || []).concat(d.growSegments || []).forEach(function (seg) {
        bandsOf(seg).forEach(function (band) {
          if (band[0] < hourMin) hourMin = band[0];
          if (band[1] > hourMax) hourMax = band[1];
        });
      });
    });
    if (hourMin > hourMax) { hourMin = 0; hourMax = 24; }
    var axisMin = Math.floor(hourMin);
    var axisMax = Math.ceil(hourMax);
    if (axisMax <= axisMin) axisMax = axisMin + 4;
    var axisSpan = axisMax - axisMin;
    var axisInterval = axisSpan <= 6 ? 1 : (axisSpan <= 12 ? 2 : (axisSpan <= 18 ? 3 : 4));

    function bandSeries(name, color, offset, type) {
      return {
        name: name,
        type: 'custom',
        renderItem: function (params, api) {
          var idx = api.value(0);
          var bandWidth = calcBandWidth(api.getWidth());
          var y1 = api.coord([idx, api.value(1)])[1];
          var y2 = api.coord([idx, api.value(2)])[1];
          var y = Math.min(y1, y2);
          var height = Math.abs(y2 - y1);
          if (!isFinite(height) || height < 1) height = 1;
          return {
            type: 'rect',
            shape: {
              x: api.coord([idx, api.value(1)])[0] - bandWidth / 2 + offset,
              y: y,
              width: bandWidth,
              height: height,
              r: 3
            },
            style: { fill: color },
            emphasis: { style: { shadowBlur: 8, shadowColor: color } }
          };
        },
        encode: { x: 0, y: [1, 2] },
        data: collectItems(type)
      };
    }

    var levelOrder = Object.keys(LEVEL_COLORS);
    var series = levelOrder.map(function (key) {
      return bandSeries(ST_LEVEL_LABEL[key], LEVEL_COLORS[key], 0, key);
    });
    series.push(bandSeries('补光灯', '#806CA8', 0, 'grow'));

    chart.setOption({
      animationDuration: 520,
      textStyle: { fontFamily: FONT, color: TEXT_COLOR },
      title: titleOption(rangeText),
      grid: { left: 52, right: 52, top: 56, bottom: 48 },
      legend: {
        bottom: 0,
        left: 'center',
        orient: 'horizontal',
        itemGap: 12,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: TEXT_COLOR, fontSize: LEGEND_SIZE },
        data: levelOrder.map(function (k) {
          return { name: ST_LEVEL_LABEL[k], itemStyle: { color: LEVEL_COLORS[k] } };
        }).concat([{ name: '补光灯', itemStyle: { color: '#806CA8' } }])
      },
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(15,26,23,0.94)',
        borderWidth: 0,
        textStyle: { color: '#EAF6F2', fontSize: 12 },
        formatter: function (p) {
          var d = p.data;
          if (!d) return '';
          return d.day + '<br/>' + d.start + '–' + d.end + ' · ' + d.label + '<br/>' + d.hours + ' 小时';
        }
      },
      dataZoom: pz || null,
      xAxis: {
        type: 'category',
        data: labels,
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
        axisTick: { show: false },
        axisLabel: { color: AXIS_COLOR, fontSize: 11, hideOverlap: true }
      },
      yAxis: [{
        type: 'value', min: axisMin, max: axisMax, interval: axisInterval, inverse: true,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: AXIS_COLOR, fontSize: 11,
          formatter: function (v) { return (v < 10 ? '0' : '') + v + ':00'; }
        },
        splitLine: { lineStyle: { color: SPLIT_COLOR } }
      }, {
        type: 'value', min: axisMin, max: axisMax, interval: axisInterval, inverse: true,
        position: 'right',
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: {
          color: AXIS_COLOR, fontSize: 11,
          formatter: function (v) { return (v < 10 ? '0' : '') + v + ':00'; }
        },
        splitLine: { show: false }
      }],
      series: series
    }, true);
    if (pz) bindVisibleRangeTitle(chart, days);
  }

  /* ---------------- 每日环境：日晒程度分布 ---------------- */
  function renderEnvLevel(id, data) {
    var el = document.getElementById(id);
    if (!el) return;
    var items = (data && data.items) || [];
    if (!items.length) {
      emptyInto(id, '还没有日晒程度数据。记录环境时选一下「直射 / 隔玻璃 / 纱帘后」等程度即可。');
      return;
    }
    clearEmpty(id);
    var chart = init(id);
    if (!chart) return;

    var total = data.total || items.reduce(function (s, it) { return s + it.count; }, 0);
    var rangeText = data.rangeText || '';

    chart.setOption({
      animationDuration: 520,
      textStyle: { fontFamily: FONT, color: TEXT_COLOR },
      title: titleOption(rangeText),
      tooltip: {
        trigger: 'item',
        backgroundColor: 'rgba(15,26,23,0.94)',
        borderWidth: 0,
        textStyle: { color: '#EAF6F2', fontSize: 12 },
        formatter: function (p) {
          var pct = p.percent;
          if (p.seriesIndex > 0 && total) pct = Math.round(p.value / total * 1000) / 10;
          return p.marker + p.name + '：' + p.value + ' 天（' + pct + '%）';
        }
      },
      legend: {
        orient: 'horizontal',
        left: 'center',
        bottom: 0,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        itemGap: 12,
        textStyle: { color: TEXT_COLOR, fontSize: LEGEND_SIZE },
        data: items.map(function (it) { return it.label; })
      },
      series: (function () {
        var series = [{
          type: 'pie',
          radius: ['42%', '63%'],
          center: ['50%', '48%'],
          avoidLabelOverlap: true,
          label: {
            show: true,
            formatter: function (p) { return p.name + ' ' + p.value; },
            color: '#1A2B27',
            fontSize: 11,
            fontWeight: 600
          },
          labelLine: { show: true, length: 6, length2: 6 },
          itemStyle: { borderColor: '#FFFFFF', borderWidth: 2 },
          data: items.map(function (it) {
            return { name: it.label, value: it.count, itemStyle: { color: it.color } };
          })
        }];

        var grow = data.grow;
        if (grow && grow.days > 0) {
          series.push({
            type: 'pie',
            radius: ['29%', '38%'],
            center: ['50%', '48%'],
            avoidLabelOverlap: true,
            label: {
              show: true,
              position: 'inside',
              formatter: function (p) { return p.name + ' ' + p.value; },
              color: '#FFFFFF',
              fontSize: 10,
              fontWeight: 600
            },
            labelLine: { show: false },
            itemStyle: { borderColor: '#FFFFFF', borderWidth: 2 },
            data: [
              {
                name: '已补光', value: grow.days, itemStyle: { color: '#806CA8' },
                label: { position: 'center', color: '#1A2B27', fontSize: 12, fontWeight: 700 }
              },
              { name: '未补光', value: grow.noDays, itemStyle: { color: '#E5E7EB' }, label: { color: '#5B6B66' } }
            ].filter(function (it) { return it.value > 0; })
          });
        }
        return series;
      })()
    }, true);
  }

  /* ---------------- 温度与养护：每日高低温 + 浇水/施肥时点 ----------------
   * data: { days: [{day, high, low, diff}], water: [{idx, note}], fert: [{idx, note}], label }
   * 统一用 category 日轴：高低温按天落在格子里，事件散点用轴索引定位
   */
  function renderTempMixed(id, data) {
    var el = document.getElementById(id);
    if (!el) return;

    var days = (data && data.days) || [];
    var hasValue = days.some(function (d) { return d.high !== null || d.low !== null; });
    if (!hasValue) {
      emptyInto(id, '这个范围还没有每日环境记录。去「地点」页点「记环境」填上当天高低温，这里就会出现温度区间与浇水/施肥时点。');
      return;
    }
    clearEmpty(id);
    var chart = init(id);
    if (!chart) return;

    var labels = days.map(function (d) { return shortDay(d.day); });
    var lows = days.map(function (d) { return d.low; });
    var bands = days.map(function (d) {
      if (d.high === null || d.low === null) return null;
      return Math.round((d.high - d.low) * 10) / 10;
    });
    var highs = days.map(function (d) { return d.high; });

    var waterSet = {};
    var waterData = ((data && data.water) || []).map(function (p) {
      waterSet[p.idx] = true;
      return [p.idx, 2];
    });
    var fertSet = {};
    var fertData = ((data && data.fert) || []).map(function (p) {
      fertSet[p.idx] = true;
      return [p.idx, 7];
    });

    var label = (data && data.label) ? data.label : '';

    chart.setOption({
      animationDuration: 480,
      textStyle: { fontFamily: FONT, color: TEXT_COLOR },
      grid: { left: 46, right: 24, top: 44, bottom: 40 },
      legend: {
        top: 0,
        right: 0,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: TEXT_COLOR, fontSize: 11.5 },
        data: ['最高温', '最低温', '浇水', '施肥']
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(15,26,23,0.94)',
        borderWidth: 0,
        textStyle: { color: '#EAF6F2', fontSize: 12 },
        formatter: function (params) {
          if (!params || !params.length) return '';
          var i = params[0].dataIndex;
          var d = days[i] || {};
          var lines = [d.day || '', label ? '范围：' + label : ''].filter(Boolean);
          if (d.low !== null && d.low !== undefined) lines.push('最低 ' + d.low + ' °C');
          if (d.high !== null && d.high !== undefined) lines.push('最高 ' + d.high + ' °C');
          if (d.diff !== null && d.diff !== undefined) lines.push('日较差 ' + d.diff + ' °C');
          if (waterSet[i]) lines.push('💧 这天浇过水');
          if (fertSet[i]) lines.push('🌱 这天施过肥');
          return lines.join('<br/>');
        }
      },
      xAxis: {
        type: 'category',
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
        axisTick: { show: false },
        axisLabel: { color: AXIS_COLOR, fontSize: 11, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: [
        {
          type: 'value',
          name: '°C',
          nameTextStyle: { color: AXIS_COLOR, fontSize: 11 },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 },
          splitLine: { lineStyle: { color: SPLIT_COLOR } },
          scale: true
        },
        { type: 'value', min: 0, max: 10, show: false }
      ],
      series: [
        {
          name: '最低温',
          type: 'line',
          stack: 'band',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 5,
          showSymbol: days.length <= 40,
          connectNulls: false,
          lineStyle: { width: 2, color: '#2563EB' },
          itemStyle: { color: '#2563EB', borderColor: '#FFFFFF', borderWidth: 1.2 },
          areaStyle: {
            color: linearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(37,99,235,0.14)' },
              { offset: 1, color: 'rgba(37,99,235,0.02)' }
            ])
          },
          data: lows
        },
        {
          name: '温差带',
          type: 'line',
          stack: 'band',
          symbol: 'none',
          lineStyle: { width: 0, opacity: 0 },
          areaStyle: {
            color: linearGradient(0, 0, 0, 1, [
              { offset: 0, color: 'rgba(245,158,11,0.30)' },
              { offset: 1, color: 'rgba(245,158,11,0.08)' }
            ])
          },
          silent: true,
          data: bands,
          z: 1
        },
        {
          name: '最高温',
          type: 'line',
          smooth: 0.2,
          symbol: 'circle',
          symbolSize: 5,
          showSymbol: days.length <= 40,
          connectNulls: false,
          lineStyle: { width: 2.2, color: '#DC2626' },
          itemStyle: { color: '#DC2626', borderColor: '#FFFFFF', borderWidth: 1.2 },
          data: highs,
          z: 3
        },
        {
          name: '浇水',
          type: 'scatter',
          yAxisIndex: 1,
          symbol: 'circle',
          symbolSize: 10,
          itemStyle: { color: '#2563EB', shadowBlur: 8, shadowColor: 'rgba(37,99,235,0.45)' },
          data: waterData,
          z: 5
        },
        {
          name: '施肥',
          type: 'scatter',
          yAxisIndex: 1,
          symbol: 'diamond',
          symbolSize: 11,
          itemStyle: { color: '#F59E0B', shadowBlur: 8, shadowColor: 'rgba(245,158,11,0.45)' },
          data: fertData,
          z: 6
        }
      ]
    }, true);
  }

  function shortDay(day) {
    if (!day) return '';
    var parts = String(day).split('-');
    if (parts.length < 3) return day;
    return Number(parts[1]) + '/' + Number(parts[2]);
  }

  var ST_LEVEL_LABEL = {
    direct: '直射',
    glass: '隔玻璃',
    curtain: '纱帘后',
    diffuse: '散射光',
    shade: '全阴',
    none: '无光照'
  };

  var LEVEL_COLORS = {
    direct: '#F59E0B',
    glass: '#FBBF24',
    curtain: '#34D399',
    diffuse: '#60A5FA',
    shade: '#93A29D',
    none: '#CBD5E1'
  };

  /* ---------------- 城市天气趋势：城市高低温 + 可选叠加地点观测均值 ---------------- */
  function renderCityTrend(id, data) {
    var el = document.getElementById(id);
    if (!el) return;
    var days = (data && data.days) || [];
    var hasCity = days.some(function (d) { return d.high !== null || d.low !== null; });
    var hasObs = days.some(function (d) { return d.obsHigh !== null || d.obsLow !== null; });
    var overlay = data && data.overlay;
    if (!hasCity && !(overlay && hasObs)) {
      emptyInto(id, '还没有城市天气记录。在下方添加城市并录入或导入天气，这里会画出城市高低温曲线。');
      return;
    }
    clearEmpty(id);
    var chart = init(id);
    if (!chart) return;

    var labels = days.map(function (d) { return shortDay(d.day); });

    // 左右两侧温度刻度共用同一套范围：把城市高/低温与（叠加时的）观测高/低温都算进去
    var tempVals = [];
    days.forEach(function (d) {
      [d.high, d.low, overlay ? d.obsHigh : null, overlay ? d.obsLow : null].forEach(function (v) {
        if (v !== null && v !== undefined && !isNaN(v)) tempVals.push(Number(v));
      });
    });
    var tempMin = 0;
    var tempMax = 1;
    if (tempVals.length) {
      var tLo = Math.min.apply(null, tempVals);
      var tHi = Math.max.apply(null, tempVals);
      var tPad = Math.max(1, Math.ceil((tHi - tLo) * 0.1));
      tempMin = Math.floor(tLo - tPad);
      tempMax = Math.ceil(tHi + tPad);
    }

    var series = [
      {
        name: '城市高温',
        type: 'line',
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 5,
        showSymbol: days.length <= 40,
        connectNulls: false,
        lineStyle: { width: 2.2, color: '#DC2626' },
        itemStyle: { color: '#DC2626', borderColor: '#FFFFFF', borderWidth: 1.2 },
        data: days.map(function (d) { return d.high; }),
        z: 3
      },
      {
        name: '城市低温',
        type: 'line',
        smooth: 0.2,
        symbol: 'circle',
        symbolSize: 5,
        showSymbol: days.length <= 40,
        connectNulls: false,
        lineStyle: { width: 2, color: '#2563EB' },
        itemStyle: { color: '#2563EB', borderColor: '#FFFFFF', borderWidth: 1.2 },
        data: days.map(function (d) { return d.low; }),
        z: 3
      }
    ];
    var legendData = ['城市低温', '城市高温'];
    if (overlay && hasObs) {
      series.push({
        name: '观测高温',
        type: 'line',
        smooth: 0.2,
        symbol: 'none',
        connectNulls: false,
        lineStyle: { width: 1.8, color: '#F6C58A', type: 'dashed', opacity: 0.65 },
        itemStyle: { color: '#F6C58A' },
        data: days.map(function (d) { return d.obsHigh; }),
        z: 4
      });
      series.push({
        name: '观测低温',
        type: 'line',
        smooth: 0.2,
        symbol: 'none',
        connectNulls: false,
        lineStyle: { width: 1.8, color: '#7FD6CB', type: 'dashed', opacity: 0.65 },
        itemStyle: { color: '#7FD6CB' },
        data: days.map(function (d) { return d.obsLow; }),
        z: 4
      });
      legendData.push('观测高温', '观测低温');
    }

    chart.setOption({
      animationDuration: 480,
      textStyle: { fontFamily: FONT, color: TEXT_COLOR },
      grid: { left: 46, right: 46, top: 44, bottom: 40 },
      legend: {
        top: 0,
        right: 0,
        icon: 'roundRect',
        itemWidth: 10,
        itemHeight: 10,
        textStyle: { color: TEXT_COLOR, fontSize: 11.5 },
        data: legendData
      },
      tooltip: {
        trigger: 'axis',
        backgroundColor: 'rgba(15,26,23,0.94)',
        borderWidth: 0,
        textStyle: { color: '#EAF6F2', fontSize: 12 },
        formatter: function (params) {
          if (!params || !params.length) return '';
          var i = params[0].dataIndex;
          var d = days[i] || {};
          var lines = [d.day || ''];
          if (d.low !== null && d.low !== undefined) lines.push('城市最低 ' + d.low + ' °C');
          if (d.high !== null && d.high !== undefined) lines.push('城市最高 ' + d.high + ' °C');
          if (d.weather) lines.push('天气 ' + d.weather);
          if (overlay && d.obsHigh !== null && d.obsHigh !== undefined) lines.push('地点观测最高均值 ' + d.obsHigh + ' °C');
          if (overlay && d.obsLow !== null && d.obsLow !== undefined) lines.push('地点观测最低均值 ' + d.obsLow + ' °C');
          if (d.high !== null && d.high !== undefined && d.obsHigh !== null && d.obsHigh !== undefined) {
            lines.push('高温差 ' + (Math.round((d.high - d.obsHigh) * 10) / 10) + ' °C');
          }
          return lines.join('<br/>');
        }
      },
      xAxis: {
        type: 'category',
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: SPLIT_COLOR } },
        axisTick: { show: false },
        axisLabel: { color: AXIS_COLOR, fontSize: 11, hideOverlap: true },
        splitLine: { show: false }
      },
      yAxis: [
        {
          type: 'value',
          name: '°C',
          min: tempMin,
          max: tempMax,
          nameTextStyle: { color: AXIS_COLOR, fontSize: 11 },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 },
          splitLine: { lineStyle: { color: SPLIT_COLOR } }
        },
        {
          type: 'value',
          position: 'right',
          min: tempMin,
          max: tempMax,
          axisLine: { show: false },
          axisTick: { show: false },
          axisLabel: { color: AXIS_COLOR, fontSize: 11 },
          splitLine: { show: false }
        }
      ],
      series: series
    }, true);
  }

  function resizeAll() {
    if (!ec()) return;
    Object.keys(instances).forEach(function (k) {
      try { instances[k].resize(); } catch (e) { /* noop */ }
    });
  }

  global.PJCharts = {
    renderInterval: withEcharts(renderInterval),
    renderTemp: withEcharts(renderTemp),
    renderEnvTemp: withEcharts(renderEnvTemp),
    renderSunTrend: withEcharts(renderSunTrend),
    renderEnvLevel: withEcharts(renderEnvLevel),
    renderCityTrend: withEcharts(renderCityTrend),
    renderTempMixed: withEcharts(renderTempMixed),
    resizeAll: resizeAll,
    dispose: dispose,
    preload: ensureEcharts
  };

  // 首屏渲染完成后再空闲预加载 ECharts（不阻塞首屏；不预加载也不影响使用）
  function schedulePreload() {
    if (typeof global.requestIdleCallback === 'function') {
      global.requestIdleCallback(function () { ensureEcharts(); }, { timeout: 4000 });
    } else {
      setTimeout(function () { ensureEcharts(); }, 1500);
    }
  }
  if (typeof global.addEventListener === 'function') {
    global.addEventListener('load', schedulePreload);
  } else {
    setTimeout(schedulePreload, 1800);
  }
})(window);
