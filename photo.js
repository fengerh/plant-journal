/* photo.js —— 照片管线：压缩、缩略图、objectURL 缓存回收、base64 互转
 * 暴露 window.PJPhoto
 */
(function (global) {
  'use strict';

  var MAX_EDGE = 1000;      // 原图长边上限
  var THUMB_EDGE = 320;     // 缩略图长边
  var QUALITY = 0.82;
  var THUMB_QUALITY = 0.78;

  var urlCache = {};        // id -> { url, blob }

  function formatBytes(n) {
    if (!n || n < 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB'];
    var i = 0;
    var v = n;
    while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1; }
    return (i === 0 ? v : v.toFixed(v >= 10 ? 0 : 1)) + ' ' + units[i];
  }

  function loadImage(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ img: img, url: url }); };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('图片解码失败')); };
      img.src = url;
    });
  }

  function drawScaled(img, maxEdge) {
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;
    var scale = Math.min(1, maxEdge / Math.max(w, h));
    var cw = Math.max(1, Math.round(w * scale));
    var ch = Math.max(1, Math.round(h * scale));
    var canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    var ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, cw, ch);
    return { canvas: canvas, w: cw, h: ch };
  }

  function canvasToBlob(canvas, quality) {
    return new Promise(function (resolve, reject) {
      if (canvas.toBlob) {
        canvas.toBlob(function (blob) {
          if (blob) resolve(blob); else reject(new Error('图片编码失败'));
        }, 'image/jpeg', quality);
      } else {
        try {
          var data = canvas.toDataURL('image/jpeg', quality).split(',')[1];
          resolve(base64ToBlob(data, 'image/jpeg'));
        } catch (err) { reject(err); }
      }
    });
  }

  /* 压缩一张图片，返回 { blob, thumbBlob, w, h, mime } */
  function compress(file) {
    return loadImage(file).then(function (res) {
      var full = drawScaled(res.img, MAX_EDGE);
      var thumb = drawScaled(res.img, THUMB_EDGE);
      URL.revokeObjectURL(res.url);
      return Promise.all([
        canvasToBlob(full.canvas, QUALITY),
        canvasToBlob(thumb.canvas, THUMB_QUALITY)
      ]).then(function (blobs) {
        return { blob: blobs[0], thumbBlob: blobs[1], w: full.w, h: full.h, mime: 'image/jpeg' };
      });
    });
  }

  /* 把 canvas 一次性转成 blob，用于示例数据 */
  function canvasBlob(canvas, quality) {
    return canvasToBlob(canvas, quality || QUALITY);
  }

  /* objectURL 缓存：同一张图重复渲染不重复创建 */
  function urlFor(key, blob) {
    if (!blob) return '';
    var hit = urlCache[key];
    if (hit && hit.blob === blob) return hit.url;
    if (hit) URL.revokeObjectURL(hit.url);
    var url = URL.createObjectURL(blob);
    urlCache[key] = { url: url, blob: blob };
    return url;
  }

  function urlOfPhoto(photo) {
    if (!photo) return '';
    return urlFor('thumb:' + photo.id, photo.thumbBlob || photo.blob);
  }

  function urlOfFull(photo) {
    if (!photo) return '';
    return urlFor('full:' + photo.id, photo.blob || photo.thumbBlob);
  }

  function revoke(key) {
    var hit = urlCache[key];
    if (hit) { URL.revokeObjectURL(hit.url); delete urlCache[key]; }
  }

  function revokePrefix(prefix) {
    Object.keys(urlCache).forEach(function (k) {
      if (k.indexOf(prefix) === 0) revoke(k);
    });
  }

  /* 内容哈希：优先 SHA-256（需安全上下文），否则降级为 FNV-1a + 字节数
   * 返回值形如 'sha256:ab12…' / 'fnv1a:204800-1a2b3c4d'，用于照片按内容去重
   */
  function fnvKey(buf) {
    var bytes = new Uint8Array(buf);
    var h = 0x811c9dc5;
    for (var i = 0; i < bytes.length; i += 1) {
      h ^= bytes[i];
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return 'fnv1a:' + bytes.length + '-' + h.toString(16);
  }

  function hashKey(blob) {
    if (!blob || typeof blob.arrayBuffer !== 'function') return Promise.resolve('');
    return blob.arrayBuffer().then(function (buf) {
      var subtle = global.crypto && global.crypto.subtle;
      if (subtle && typeof subtle.digest === 'function') {
        return subtle.digest('SHA-256', buf).then(function (digest) {
          var bytes = new Uint8Array(digest);
          var hex = '';
          for (var i = 0; i < bytes.length; i += 1) {
            hex += (bytes[i] < 16 ? '0' : '') + bytes[i].toString(16);
          }
          return 'sha256:' + hex;
        }).catch(function () { return fnvKey(buf); });
      }
      return fnvKey(buf);
    }).catch(function () { return ''; });
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result || '');
        resolve(s.slice(s.indexOf(',') + 1));
      };
      reader.onerror = function () { reject(reader.error || new Error('读取图片失败')); };
      reader.readAsDataURL(blob);
    });
  }

  function base64ToBlob(b64, mime) {
    var binary = atob(b64);
    var len = binary.length;
    var bytes = new Uint8Array(len);
    for (var i = 0; i < len; i += 1) bytes[i] = binary.charCodeAt(i);
    return new Blob([bytes], { type: mime || 'image/jpeg' });
  }

  global.PJPhoto = {
    compress: compress,
    canvasBlob: canvasBlob,
    urlFor: urlFor,
    urlOfPhoto: urlOfPhoto,
    urlOfFull: urlOfFull,
    revoke: revoke,
    revokePrefix: revokePrefix,
    blobToBase64: blobToBase64,
    base64ToBlob: base64ToBlob,
    hashKey: hashKey,
    formatBytes: formatBytes,
    MAX_EDGE: MAX_EDGE,
    THUMB_EDGE: THUMB_EDGE
  };
})(window);
