import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const captureSource = readFileSync(new URL("../js/capture.js", import.meta.url), "utf8");

function makeLines(width, height, slopeDegrees) {
  const gray = new Uint8ClampedArray(width * height).fill(255);
  const slope = Math.tan((slopeDegrees * Math.PI) / 180);
  for (let y0 = 50; y0 < height - 30; y0 += 30) {
    for (let x = 40; x < width - 40; x++) {
      const y = Math.round(y0 + slope * (x - (width - 1) / 2));
      if (y >= 0 && y < height) gray[y * width + x] = 0;
    }
  }
  return gray;
}

function rgbaFromGray(gray) {
  const rgba = new Uint8ClampedArray(gray.length * 4);
  for (let i = 0; i < gray.length; i++) {
    const offset = i * 4;
    rgba[offset] = gray[i];
    rgba[offset + 1] = gray[i];
    rgba[offset + 2] = gray[i];
    rgba[offset + 3] = 255;
  }
  return rgba;
}

function loadCapture() {
  const state = { canvases: [], rotations: [] };
  class FakeCanvas {
    constructor() {
      this.width = 1;
      this.height = 1;
      this.data = new Uint8ClampedArray(4).fill(255);
      state.canvases.push(this);
    }

    getContext() {
      const canvas = this;
      return {
        getImageData() {
          return { data: canvas.data };
        },
        createImageData(width, height) {
          return { data: new Uint8ClampedArray(width * height * 4) };
        },
        putImageData(imageData) {
          canvas.data = imageData.data;
        },
        fillRect() {
          canvas.data = new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(255);
        },
        translate() {},
        rotate(angle) {
          state.rotations.push(angle);
        },
        drawImage() {}
      };
    }
  }

  const sandbox = {
    window: {},
    document: { createElement: () => new FakeCanvas() },
    Uint8ClampedArray
  };
  vm.runInNewContext(captureSource, sandbox);
  return { capture: sandbox.window.BoardCapture, state, FakeCanvas };
}

function sourceCanvas(FakeCanvas, width, height, gray) {
  const canvas = new FakeCanvas();
  canvas.width = width;
  canvas.height = height;
  canvas.data = rgbaFromGray(gray);
  return canvas;
}

test("deskew estimates the inverse angle for a rotated sketch", () => {
  const { capture } = loadCapture();
  const width = 600;
  const height = 400;
  const correction = capture.estimateSkewAngle(makeLines(width, height, 2), width, height, 1);
  assert.ok(Math.abs(correction + 2) <= 0.2, `expected about -2°, got ${correction}°`);
});

test("deskew leaves an already-level sketch unchanged", () => {
  const { capture } = loadCapture();
  const width = 600;
  const height = 400;
  assert.equal(capture.estimateSkewAngle(makeLines(width, height, 0), width, height, 1), 0);
});

test("deskew leaves blank and sparse-noise images unchanged", () => {
  const { capture } = loadCapture();
  const width = 600;
  const height = 400;
  const blank = new Uint8ClampedArray(width * height).fill(255);
  const noise = blank.slice();
  for (let i = 0; i < 400; i++) noise[(i * 7919) % noise.length] = 0;
  assert.equal(capture.estimateSkewAngle(blank, width, height, 1), 0);
  assert.equal(capture.estimateSkewAngle(noise, width, height, 1), 0);
});

test("preprocess does not rotate an already-level sketch", () => {
  const { capture, state, FakeCanvas } = loadCapture();
  const width = 600;
  const height = 400;
  const result = capture.preprocess(sourceCanvas(FakeCanvas, width, height, makeLines(width, height, 0)));

  assert.equal(result.deskewAngle, 0);
  assert.equal(state.rotations.length, 0);
});

test("preprocess applies deskew on an expanded white canvas", () => {
  const { capture, state, FakeCanvas } = loadCapture();
  const width = 600;
  const height = 400;
  const result = capture.preprocess(sourceCanvas(FakeCanvas, width, height, makeLines(width, height, 2)));

  assert.ok(Math.abs(result.deskewAngle + 2) <= 0.2);
  assert.equal(state.rotations.length, 1);
  assert.ok(Math.abs(state.rotations[0] - (result.deskewAngle * Math.PI) / 180) < 1e-8);
  assert.ok(state.canvases[1].width > width);
  assert.ok(state.canvases[1].height > height);
});

test("automatic threshold keeps pure black ink in binary sketches", () => {
  const { capture, FakeCanvas } = loadCapture();
  const width = 80;
  const height = 60;
  const gray = new Uint8ClampedArray(width * height).fill(255);
  for (let y = 20; y < 35; y++) {
    for (let x = 25; x < 50; x++) gray[y * width + x] = 0;
  }
  const result = capture.preprocess(sourceCanvas(FakeCanvas, width, height, gray), { deskew: false });
  assert.equal(result.threshold, 1);
  assert.ok(result.bounds.width < width);
  assert.ok(result.bounds.height < height);
});
