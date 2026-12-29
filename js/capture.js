/* Capture and preprocessing helpers for photos of hand-drawn sketches.
   Everything runs locally in the browser: no uploads, no dependencies. */
(function () {
  "use strict";

  var MAX_SIDE = 1600;

  function loadImageFromFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file || !file.type || file.type.indexOf("image/") !== 0) {
        reject(new Error("Please choose an image file."));
        return;
      }
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error("That file could not be read as an image."));
      };
      img.src = url;
    });
  }

  function drawToCanvas(img, maxSide) {
    var limit = maxSide || MAX_SIDE;
    var scale = Math.min(1, limit / Math.max(img.naturalWidth, img.naturalHeight));
    var canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    var ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas;
  }

  function getGrayscale(ctx, width, height) {
    var data = ctx.getImageData(0, 0, width, height).data;
    var gray = new Uint8ClampedArray(width * height);
    for (var i = 0; i < gray.length; i++) {
      var o = i * 4;
      gray[i] = 0.299 * data[o] + 0.587 * data[o + 1] + 0.114 * data[o + 2];
    }
    return gray;
  }

  function stretchContrast(gray) {
    var min = 255;
    var max = 0;
    var i;
    for (i = 0; i < gray.length; i++) {
      if (gray[i] < min) min = gray[i];
      if (gray[i] > max) max = gray[i];
    }
    if (max - min < 10) return gray;
    var span = max - min;
    var out = new Uint8ClampedArray(gray.length);
    for (i = 0; i < gray.length; i++) {
      out[i] = ((gray[i] - min) * 255) / span;
    }
    return out;
  }

  /* Otsu's method: pick the threshold that best separates paper from ink. */
  function otsuThreshold(gray) {
    var hist = new Array(256).fill(0);
    for (var i = 0; i < gray.length; i++) hist[gray[i]]++;
    var total = gray.length;
    var sum = 0;
    for (var t = 0; t < 256; t++) sum += t * hist[t];
    var sumB = 0;
    var wB = 0;
    var best = 0;
    var bestT = 127;
    for (var th = 0; th < 256; th++) {
      wB += hist[th];
      if (wB === 0) continue;
      var wF = total - wB;
      if (wF === 0) break;
      sumB += th * hist[th];
      var mB = sumB / wB;
      var mF = (sum - sumB) / wF;
      var between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) {
        best = between;
        bestT = th;
      }
    }
    // `preprocess` treats pixels below the threshold as ink. Return the first
    // value above the darkest class so pure black/white images retain their ink.
    return Math.min(255, bestT + 1);
  }

  function projectionScore(gray, width, height, threshold, angle) {
    // Estimate at a bounded resolution so large camera photos stay responsive.
    var sampleStep = Math.max(1, Math.ceil(Math.max(width, height) / 600));
    var diagonal = Math.ceil(Math.sqrt(width * width + height * height) / sampleStep) + 2;
    var rows = new Uint32Array(diagonal);
    var centerX = (width - 1) / 2;
    var centerY = (height - 1) / 2;
    var sin = Math.sin(angle);
    var cos = Math.cos(angle);
    var total = 0;

    for (var y = 0; y < height; y += sampleStep) {
      for (var x = 0; x < width; x += sampleStep) {
        if (gray[y * width + x] < threshold) {
          var rotatedY = (sin * (x - centerX) + cos * (y - centerY)) / sampleStep;
          var row = Math.round(rotatedY + diagonal / 2);
          if (row >= 0 && row < diagonal) rows[row]++;
          total++;
        }
      }
    }

    if (total < 50) return 0;
    var score = 0;
    for (var i = 0; i < rows.length; i++) score += rows[i] * rows[i];
    return score / (total * total);
  }

  /* Return the small correction angle (degrees) that best aligns horizontal
     ink rows. A minimum score improvement prevents rotating already-level or
     unstructured sketches because of pixel noise. */
  function estimateSkewAngle(gray, width, height, threshold) {
    if (!gray || width < 2 || height < 2) return 0;

    var maxAngle = (6 * Math.PI) / 180;
    var coarseStep = (0.5 * Math.PI) / 180;
    var sampleStep = Math.max(1, Math.ceil(Math.max(width, height) / 600));
    var sampledPixels = Math.ceil(width / sampleStep) * Math.ceil(height / sampleStep);
    var inkPixels = 0;
    for (var y = 0; y < height; y += sampleStep) {
      for (var x = 0; x < width; x += sampleStep) {
        if (gray[y * width + x] < threshold) inkPixels++;
      }
    }
    // A handful of isolated dots cannot provide a reliable dominant angle.
    if (inkPixels < Math.max(50, sampledPixels * 0.003)) return 0;

    var baseline = projectionScore(gray, width, height, threshold, 0);
    if (baseline === 0) return 0;

    var bestAngle = 0;
    var bestScore = baseline;
    for (var angle = -maxAngle; angle <= maxAngle + 1e-8; angle += coarseStep) {
      var score = projectionScore(gray, width, height, threshold, angle);
      if (score > bestScore) {
        bestScore = score;
        bestAngle = angle;
      }
    }

    var refineStep = (0.1 * Math.PI) / 180;
    var refineStart = Math.max(-maxAngle, bestAngle - coarseStep);
    var refineEnd = Math.min(maxAngle, bestAngle + coarseStep);
    for (var refined = refineStart; refined <= refineEnd + 1e-8; refined += refineStep) {
      var refinedScore = projectionScore(gray, width, height, threshold, refined);
      if (refinedScore > bestScore) {
        bestScore = refinedScore;
        bestAngle = refined;
      }
    }

    if (
      Math.abs(bestAngle) < (0.35 * Math.PI) / 180 ||
      Math.abs(bestAngle) >= maxAngle - coarseStep ||
      bestScore < baseline * 1.015
    ) {
      return 0;
    }
    return (bestAngle * 180) / Math.PI;
  }

  function rotateCanvas(sourceCanvas, angleDegrees) {
    if (!angleDegrees) return sourceCanvas;

    var angle = (angleDegrees * Math.PI) / 180;
    var width = sourceCanvas.width;
    var height = sourceCanvas.height;
    var sin = Math.abs(Math.sin(angle));
    var cos = Math.abs(Math.cos(angle));
    var rotated = document.createElement("canvas");
    rotated.width = Math.ceil(width * cos + height * sin);
    rotated.height = Math.ceil(height * cos + width * sin);

    var ctx = rotated.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, rotated.width, rotated.height);
    ctx.translate(rotated.width / 2, rotated.height / 2);
    ctx.rotate(angle);
    ctx.drawImage(sourceCanvas, -width / 2, -height / 2);
    return rotated;
  }

  function findInkBounds(gray, width, height, threshold) {
    var pad = 8;
    var minX = width;
    var minY = height;
    var maxX = -1;
    var maxY = -1;
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        if (gray[y * width + x] < threshold) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0) return null;
    return {
      x: Math.max(0, minX - pad),
      y: Math.max(0, minY - pad),
      width: Math.min(width, maxX + pad + 1) - Math.max(0, minX - pad),
      height: Math.min(height, maxY + pad + 1) - Math.max(0, minY - pad)
    };
  }

  /* Turn a photo of a sketch into a clean, cropped black-on-white canvas.
     options.threshold: 0 means auto (Otsu); options.deskew: false disables rotation. */
  function preprocess(sourceCanvas, options) {
    var opts = options || {};
    var width = sourceCanvas.width;
    var height = sourceCanvas.height;
    var ctx = sourceCanvas.getContext("2d");
    var gray = stretchContrast(getGrayscale(ctx, width, height));
    var manualThreshold = opts.threshold && opts.threshold > 0;
    var threshold = manualThreshold ? opts.threshold : otsuThreshold(gray);
    var deskewAngle = opts.deskew === false ? 0 : estimateSkewAngle(gray, width, height, threshold);
    if (deskewAngle) {
      sourceCanvas = rotateCanvas(sourceCanvas, deskewAngle);
      width = sourceCanvas.width;
      height = sourceCanvas.height;
      ctx = sourceCanvas.getContext("2d");
      gray = stretchContrast(getGrayscale(ctx, width, height));
      if (!manualThreshold) threshold = otsuThreshold(gray);
    }
    var bounds = findInkBounds(gray, width, height, threshold);
    if (!bounds) {
      bounds = { x: 0, y: 0, width: width, height: height };
    }
    var out = document.createElement("canvas");
    out.width = bounds.width;
    out.height = bounds.height;
    var outCtx = out.getContext("2d");
    var outData = outCtx.createImageData(bounds.width, bounds.height);
    for (var y = 0; y < bounds.height; y++) {
      for (var x = 0; x < bounds.width; x++) {
        var g = gray[(bounds.y + y) * width + (bounds.x + x)];
        var v = g < threshold ? 0 : 255;
        var o = (y * bounds.width + x) * 4;
        outData.data[o] = v;
        outData.data[o + 1] = v;
        outData.data[o + 2] = v;
        outData.data[o + 3] = 255;
      }
    }
    outCtx.putImageData(outData, 0, 0);
    return { canvas: out, threshold: threshold, bounds: bounds, deskewAngle: deskewAngle };
  }

  function startCamera(videoEl) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.reject(new Error("Camera capture is not supported in this browser."));
    }
    return navigator.mediaDevices
      .getUserMedia({ video: { facingMode: "environment" } })
      .then(function (stream) {
        videoEl.srcObject = stream;
        return videoEl.play().then(function () {
          return stream;
        });
      });
  }

  function stopCamera(stream, videoEl) {
    if (stream) {
      stream.getTracks().forEach(function (track) {
        track.stop();
      });
    }
    if (videoEl) videoEl.srcObject = null;
  }

  window.BoardCapture = {
    loadImageFromFile: loadImageFromFile,
    drawToCanvas: drawToCanvas,
    preprocess: preprocess,
    estimateSkewAngle: estimateSkewAngle,
    startCamera: startCamera,
    stopCamera: stopCamera
  };
})();
