// SRT / WebVTT caption files <-> ClipForge text clips.
function parseTime(s) {
  const m = /(?:(\d+):)?(\d{1,2}):(\d{1,2})[,.](\d{1,3})/.exec(s);
  if (!m) return NaN;
  return (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0') / 1000;
}

function parseSubtitles(text) {
  const items = [];
  const blocks = text.replace(/^﻿/, '').replace(/\r/g, '').split(/\n{2,}/);
  for (const b of blocks) {
    const lines = b.split('\n').filter((l) => l.trim() !== '');
    const ti = lines.findIndex((l) => l.includes('-->'));
    if (ti < 0) continue;
    const [a, z] = lines[ti].split('-->');
    const start = parseTime(a), end = parseTime(z);
    const body = lines.slice(ti + 1).join('\n').replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '').trim();
    if (isFinite(start) && isFinite(end) && end > start && body) items.push({ text: body, start, end });
  }
  if (!items.length) throw new Error('자막을 찾지 못했습니다 (SRT 또는 VTT 형식인지 확인하세요)');
  return items;
}

function fmt(t, sep) {
  const ms = Math.round(Math.max(0, t) * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), s = Math.floor((ms % 60000) / 1000);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${p(h)}:${p(m)}:${p(s)}${sep}${p(ms % 1000, 3)}`;
}

function toSrt(items) {
  return items.map((it, i) => `${i + 1}\n${fmt(it.start, ',')} --> ${fmt(it.end, ',')}\n${it.text}\n`).join('\n');
}
function toVtt(items) {
  return 'WEBVTT\n\n' + items.map((it) => `${fmt(it.start, '.')} --> ${fmt(it.end, '.')}\n${it.text}\n`).join('\n');
}

module.exports = { parseSubtitles, toSrt, toVtt };
