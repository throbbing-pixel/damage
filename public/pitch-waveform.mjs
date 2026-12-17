// Cache only for the lifetime of the selected video. Review edits rebuild the checklist.
const audio = new WeakMap();
const clamp = x => Math.max(0, Math.min(x, 1));

export function pitchPoints({frames = [], settings}) {
  const { targetMidi, toleranceCents, start, end } = settings;
  return frames.filter(f => f.time >= start && f.time <= end && Number.isFinite(f.midi))
    .map(f => {
      const cents = (f.midi - targetMidi) * 100;
      return { ...f, cents, onTarget: Math.abs(cents) <= toleranceCents };
    });
}

export function pitchAt(points, time) {
  // 25 ms analyzer hop. Leave missing/unvoiced frames empty.
  return points.find(f => Math.abs(f.time - time) <= .0125);
}

function drawPlot(canvas, duration, waveform, points, settings) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const style = getComputedStyle(canvas);
  const color = key => style.getPropertyValue('--studio-' + key).trim();
  const amplitude = color('info');
  const good = color('success'), miss = color('review-failed'), muted = color('border-strong');
  const x = time => clamp(time / duration) * w;
  const start = x(settings.start), end = x(settings.end);
  ctx.fillStyle = color('workspace');
  ctx.fillRect(start, 0, end - start, h);
  if (waveform) {
    const {peaks, step} = waveform;
    const norm = Math.max(1, ...peaks);
    for (let i = 0; i < w; i += 2) {
      let peak = 0;
      const last = Math.min(peaks.length, Math.ceil((i + 2) * duration / (w * step)));
      for (let j = Math.floor(i * duration / (w * step)); j < last; j++) peak = Math.max(peak, peaks[j]);
      const height = Math.max(.5, Math.pow(peak / norm, .75) * 18);
      ctx.fillStyle = i >= start && i < end ? amplitude : muted;
      ctx.fillRect(i, 21 - height, 1.5, 2 * height);
    }
  }
  // Keep the target centered, including when an entire performance is an octave away.
  const mid = 69;
  const factor = 21 / Math.max(150, settings.toleranceCents * 1.5, ...points.map(f => Math.abs(f.cents)));
  const band = settings.toleranceCents * factor;
  ctx.fillStyle = good;
  ctx.globalAlpha = .15;
  ctx.fillRect(start, mid - band, end - start, band * 2);
  ctx.globalAlpha = 1;
  ctx.strokeStyle = good;
  ctx.setLineDash([3, 3]);
  ctx.beginPath(); ctx.moveTo(start, mid); ctx.lineTo(end, mid); ctx.stroke();
  ctx.setLineDash([]);
  ctx.lineWidth = 2;
  ctx.lineCap = 'round';
  let prev;
  for (const p of points) {
    const y = mid - p.cents * factor;
    const join = prev && p.time - prev.time < .026;
    ctx.strokeStyle = p.onTarget ? good : miss;
    ctx.beginPath();
    ctx.moveTo(join ? prev.x : x(p.time) - .5, join ? prev.y : y);
    ctx.lineTo(x(p.time), y);
    ctx.stroke();
    prev = {x:x(p.time), y, time:p.time};
  }
}

export function mountPitchWaveform(root, video, api, base, run, signal) {
  const observer = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting || signal.aborted) return;
    observer.disconnect();
    load().catch(() => { root.textContent = 'Pitch preview unavailable.'; });
  });
  observer.observe(root);
  signal.addEventListener('abort', () => observer.disconnect(), {once:true});

  async function load() {
    if (!audio.has(video)) audio.set(video, api(base + '/waveform').catch(() => null));
    const [waveform, report] = await Promise.all([audio.get(video), api(base + '/pitch-analyses/' + run.id)]);
    if (signal.aborted) return;
    const {settings} = report, points = pitchPoints(report);
    const duration = () => Number.isFinite(video.duration) && video.duration > 0 ? video.duration :
      Math.max(settings.end, waveform ? waveform.peaks.length * waveform.step : 0);
    root.innerHTML = `<div class="pitch-caption"><span></span><strong></strong></div>
      <div class="pitch-plot" role="slider" tabindex="0" aria-label="Seek video by pitch and waveform" aria-valuemin="0">
        <canvas aria-hidden="true"></canvas><i class="pitch-playhead"></i><i class="pitch-pointer" hidden></i>
      </div>
      <div class="pitch-readout"></div><div class="pitch-key"><span>On pitch</span><span>Off pitch</span><span></span></div>`;
    const plot = root.querySelector('.pitch-plot'), canvas = plot.querySelector('canvas');
    const head = plot.querySelector('.pitch-playhead'), pointer = plot.querySelector('.pitch-pointer');
    const readout = root.querySelector('.pitch-readout');
    root.querySelector('.pitch-caption span').textContent = 'Target ' + settings.targetNote.split(' ')[0] +
      (report.measuredNote ? ' · Heard ' + report.measuredNote : '');
    root.querySelector('strong').textContent = report.status === 'inconclusive' || !Number.isFinite(report.matchPercent)
      ? 'Inconclusive' : report.matchPercent + '% exact';
    root.querySelector('.pitch-caption').title = 'Exact pitch includes the octave. The shaded band shows ±' +
      settings.toleranceCents + ' cents around the target. Only voiced frames count toward the match.';
    root.querySelector('.pitch-key span:last-child').textContent = settings.start + '–' + settings.end + 's';
    if (!waveform) root.querySelector('.pitch-caption').insertAdjacentHTML('afterend','<small>Audio waveform unavailable</small>');
    const describe = t => {
      const f = pitchAt(points, t);
      const detail = t < settings.start || t > settings.end ? 'Outside check' :
        !f ? 'No stable pitch' : f.note + ' · ' + f.hz.toFixed(1) + ' Hz · ' + (f.cents > 0 ? '+' : '') + Math.round(f.cents) + '¢';
      return t.toFixed(2) + 's · ' + detail;
    };
    let frame;
    const update = () => {
      const t = video.currentTime;
      head.style.left = 100 * clamp(t / duration()) + '%';
      plot.setAttribute('aria-valuenow', t.toFixed(2));
      const label = describe(t);
      plot.setAttribute('aria-valuetext', label);
      if (pointer.hidden) readout.textContent = label;
      cancelAnimationFrame(frame);
      if (!video.paused && !video.ended) frame = requestAnimationFrame(update);
    };
    const draw = () => {
      plot.setAttribute('aria-valuemax', duration().toFixed(2));
      drawPlot(canvas, duration(), waveform, points, settings);
      update();
    };
    const resize = new ResizeObserver(draw);
    resize.observe(plot);
    for (const name of ['play','pause','seeked','timeupdate','ended']) video.addEventListener(name, update, {signal});
    video.addEventListener('durationchange', draw, {signal});
    signal.addEventListener('abort', () => { resize.disconnect(); cancelAnimationFrame(frame); }, {once:true});
    function seek(time) {
      video.currentTime = Math.min(duration(), Math.max(0, time));
      update();
    }
    plot.onkeydown = e => {
      const t = video.currentTime;
      const moves = {ArrowLeft:t-.025, ArrowRight:t+.025, ArrowUp:t+.025, ArrowDown:t-.025, Home:0, End:duration()};
      if (!Object.hasOwn(moves, e.key)) return;
      e.preventDefault(); seek(moves[e.key]);
    };
    plot.onpointermove = e => {
      const rect = plot.getBoundingClientRect(), fraction = clamp((e.clientX - rect.left) / rect.width);
      pointer.hidden = false;
      pointer.style.left = fraction * 100 + '%';
      readout.textContent = describe(fraction * duration());
      if (plot.hasPointerCapture(e.pointerId)) seek(fraction * duration());
    };
    plot.onpointerdown = e => {
      if (e.button !== 0) return;
      plot.setPointerCapture(e.pointerId);
      plot.onpointermove(e);
    };
    plot.onpointerleave = plot.onlostpointercapture = () => { pointer.hidden = true; update(); };
    draw();
  }
}
