function applyWindow(pixelValue, slope, intercept, center, width, invert) {
  const hu = pixelValue * slope + intercept;
  if (!Number.isFinite(center) || !Number.isFinite(width) || width <= 1) {
    const v = Math.max(0, Math.min(255, hu));
    return invert ? 255 - v : v;
  }
  const min = center - 0.5 - (width - 1) / 2;
  const max = center - 0.5 + (width - 1) / 2;
  let out;
  if (hu <= min) out = 0;
  else if (hu > max) out = 255;
  else out = ((hu - (center - 0.5)) / (width - 1) + 0.5) * 255;
  out = Math.max(0, Math.min(255, out));
  return invert ? 255 - out : out;
}

module.exports = { applyWindow };
