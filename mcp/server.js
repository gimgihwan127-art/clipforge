#!/usr/bin/env node
// ClipForge MCP server (stdio). Lets Claude drive the running ClipForge editor.
// Talks to the app's local API (127.0.0.1, token from ~/.clipforge/server.json). Launches the app if needed.
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const INFO_FILE = path.join(os.homedir(), '.clipforge', 'server.json');

function readInfo() {
  try {
    return JSON.parse(fs.readFileSync(INFO_FILE, 'utf8'));
  } catch {
    return null;
  }
}

function post(info, name, args, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(args || {}));
    const req = http.request(
      { host: '127.0.0.1', port: info.port, path: `/api/${name}`, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': body.length, Authorization: `Bearer ${info.token}` }, timeout: timeoutMs },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (d) => (data += d));
        res.on('end', () => {
          try {
            resolve(JSON.parse(data));
          } catch (e) {
            reject(new Error('잘못된 응답: ' + data.slice(0, 200)));
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('ClipForge 응답 시간 초과')));
    req.on('error', reject);
    req.end(body);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function launchApp() {
  // When run via the packaged app (ELECTRON_RUN_AS_NODE=1), process.execPath is the ClipForge executable.
  const exe = process.env.CLIPFORGE_APP || (process.env.ELECTRON_RUN_AS_NODE ? process.execPath : null);
  if (!exe) return false;
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = process.platform === 'linux' && process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [];
  const child = spawn(exe, args, { detached: true, stdio: 'ignore', env });
  child.unref();
  return true;
}

let launched = false;
async function call(name, args, timeoutMs) {
  let info = readInfo();
  for (let attempt = 0; attempt < 40; attempt++) {
    if (info) {
      try {
        const r = await post(info, name, args, timeoutMs);
        if (!r.ok) throw Object.assign(new Error(r.error), { fromApp: true });
        return r.result;
      } catch (e) {
        if (e.fromApp) throw e;
        if (!/ECONNREFUSED|ECONNRESET|unauthorized/i.test(String(e.message || e.code)) && e.code !== 'ECONNREFUSED') throw e;
      }
    }
    if (!launched) {
      launched = launchApp();
      if (!launched) throw new Error('ClipForge 앱이 실행 중이 아닙니다. ClipForge를 먼저 실행해 주세요. (ClipForge is not running — please start the app.)');
    }
    await sleep(500);
    info = readInfo();
  }
  throw new Error('ClipForge 앱에 연결할 수 없습니다 (timeout).');
}

// ------------------------------------------------------------------ tool definitions
const num = (description) => ({ type: 'number', description });
const str = (description) => ({ type: 'string', description });
const transformSchema = {
  type: 'object',
  description: 'Transform. x/y are pixel offsets from the frame centre (0,0 = centred; +y = down). scale in % (100 = fit to frame). rotation in degrees. opacity 0-100.',
  properties: { x: { type: 'number' }, y: { type: 'number' }, scale: { type: 'number' }, rotation: { type: 'number' }, opacity: { type: 'number' } },
};
const transitionSchema = {
  type: 'object',
  properties: { type: { type: 'string', enum: ['none', 'fade', 'slideLeft', 'slideRight', 'slideUp', 'slideDown', 'zoom', 'wipe'] }, duration: { type: 'number' } },
};
const textStyleSchema = {
  type: 'object',
  description: 'Text style: font (CSS font-family), size (px), color (#hex), weight (100-900), italic, align (left|center|right), strokeColor, strokeWidth, bgColor (#rrggbbaa or empty), bgPadding, lineHeight, letterSpacing, reveal (0-100 % of characters shown).',
  additionalProperties: true,
};

const TOOLS = [
  {
    name: 'get_project',
    description: 'Get the current ClipForge project: settings (resolution/fps), media bin, tracks with their clips (ids, start/end on the timeline, source in-point, transform, effects, keyframes), markers and total duration. Call this first to understand the timeline. All times are in seconds.',
    inputSchema: { type: 'object', properties: {} },
    cmd: 'getProject',
  },
  {
    name: 'list_capabilities',
    description: 'List available effects (with parameters & defaults), animation presets, transitions, blend modes, easings and keyframeable properties.',
    inputSchema: { type: 'object', properties: {} },
    cmd: 'listCapabilities',
  },
  {
    name: 'new_project',
    description: 'Start a new empty project (discards the current timeline from view, it can be undone). Common sizes: 1920x1080 (YouTube), 1080x1920 (Shorts/Reels/TikTok), 1080x1080, 3840x2160.',
    inputSchema: { type: 'object', properties: { name: str('Project name'), width: num('Width px'), height: num('Height px'), fps: num('Frame rate'), background: str('Background colour #hex') } },
    cmd: 'newProject',
  },
  {
    name: 'set_project_settings',
    description: 'Change sequence settings: name, width, height, fps, background colour.',
    inputSchema: { type: 'object', properties: { name: str(''), width: num(''), height: num(''), fps: num(''), background: str('#hex') } },
    cmd: 'setSettings',
  },
  {
    name: 'import_media',
    description: 'Import video / audio / image files or Lottie animations (.json, used like a video clip with transparency) — absolute paths on the user\'s computer — into the media bin. Returns media ids, durations and resolutions.',
    inputSchema: { type: 'object', properties: { paths: { type: 'array', items: { type: 'string' }, description: 'Absolute file paths' } }, required: ['paths'] },
    cmd: 'importMedia',
  },
  {
    name: 'analyze_media',
    description: 'Analyse a media file with FFmpeg: silence ranges (source-time seconds, useful for cutting dead air), scene-change timestamps (for finding cuts) and loudness (mean/max dB).',
    inputSchema: {
      type: 'object',
      properties: {
        mediaId: str('Media id'),
        analyses: { type: 'array', items: { type: 'string', enum: ['silence', 'scenes', 'loudness'] } },
        silenceThresholdDb: num('Silence threshold in dB (default -35)'),
        minSilence: num('Minimum silence length in seconds (default 0.5)'),
        sceneThreshold: num('Scene change sensitivity 0-1 (default 0.3, lower = more cuts)'),
      },
      required: ['mediaId'],
    },
    cmd: 'analyzeMedia',
    timeout: 600000,
  },
  {
    name: 'add_clip',
    description: 'Place a media item on the timeline. Video goes on a video track (its audio plays with it), audio on an audio track, images on video tracks (default 5 s). If start is omitted the clip is appended to the end of the track. Overwrites whatever is underneath on that track.',
    inputSchema: {
      type: 'object',
      properties: {
        mediaId: str('Media id from import_media / get_project'),
        trackId: str('Track id like V1, V2, A1. Optional: a free track of the right kind is chosen.'),
        start: num('Timeline position in seconds'),
        in: num('Source in-point in seconds (trim the head of the media)'),
        duration: num('Length on the timeline in seconds (defaults to the rest of the media)'),
        speed: num('Playback speed multiplier (0.1 – 16), e.g. 2 = 200%'),
        volume: num('Volume % (100 = original)'),
        transform: transformSchema,
        transitionIn: transitionSchema,
        transitionOut: transitionSchema,
      },
      required: ['mediaId'],
    },
    cmd: 'addClip',
  },
  {
    name: 'add_text',
    description: 'Add a text / title / subtitle layer on a video track (After Effects-style text layer). Use transform.y to position (e.g. y = height*0.38 for subtitles near the bottom). Use multiple calls for a sequence of subtitles.',
    inputSchema: {
      type: 'object',
      properties: {
        text: str('Text content; \\n for new lines'),
        start: num('Start time (s)'),
        duration: num('Duration (s)'),
        trackId: str('Video track id (optional)'),
        style: textStyleSchema,
        transform: transformSchema,
        transitionIn: transitionSchema,
        transitionOut: transitionSchema,
      },
      required: ['text'],
    },
    cmd: 'addText',
  },
  {
    name: 'add_subtitles',
    description: 'Add many subtitle text clips at once. Each item: {text, start, end}. Shared style/position applied to all. Ideal for captions.',
    inputSchema: {
      type: 'object',
      properties: {
        items: { type: 'array', items: { type: 'object', properties: { text: { type: 'string' }, start: { type: 'number' }, end: { type: 'number' } }, required: ['text', 'start', 'end'] } },
        style: textStyleSchema,
        transform: transformSchema,
        trackId: str('Video track for all subtitles (optional, a free one is chosen)'),
      },
      required: ['items'],
    },
    custom: async (a) => {
      let trackId = a.trackId;
      const ids = [];
      if (!trackId) {
        const t = await call('addTrack', { kind: 'video', name: '자막' });
        trackId = t.id;
      }
      const proj = await call('getProject', {});
      const H = proj.settings.height;
      for (const it of a.items) {
        const c = await call('addText', {
          text: it.text,
          start: it.start,
          duration: Math.max(0.1, it.end - it.start),
          trackId,
          style: { size: Math.round(H * 0.045), weight: 600, strokeWidth: 3, ...(a.style || {}) },
          transform: { y: Math.round(H * 0.38), ...(a.transform || {}) },
        });
        ids.push(c.id);
      }
      return { trackId, clipIds: ids };
    },
  },
  {
    name: 'add_shape',
    description: 'Add a shape layer (rectangle or ellipse), e.g. for backgrounds, bars, highlights. Full-frame solid: width=project width, height=project height.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['rect', 'ellipse'] },
        start: num(''), duration: num(''), width: num('px'), height: num('px'), fill: str('#hex'),
        style: { type: 'object', description: 'strokeColor, strokeWidth, radius (corner radius)', additionalProperties: true },
        transform: transformSchema, trackId: str(''),
      },
    },
    cmd: 'addShape',
  },
  {
    name: 'update_clip',
    description: 'Modify a clip: move (start, trackId), trim (in, duration), speed, volume, muted, name, transform, blendMode, transitionIn/Out, text (content/style fields) or shape fields. Set overwrite:true to overwrite clips it would overlap.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: str('Clip id'),
        patch: {
          type: 'object',
          properties: {
            start: { type: 'number' }, duration: { type: 'number' }, in: { type: 'number' }, trackId: { type: 'string' }, speed: { type: 'number' },
            volume: { type: 'number' }, muted: { type: 'boolean' }, name: { type: 'string' }, transform: transformSchema,
            blendMode: { type: 'string' }, transitionIn: transitionSchema, transitionOut: transitionSchema,
            text: textStyleSchema, shape: { type: 'object', additionalProperties: true }, overwrite: { type: 'boolean' }, allowOverlap: { type: 'boolean' },
          },
        },
      },
      required: ['clipId', 'patch'],
    },
    cmd: 'updateClip',
  },
  {
    name: 'split_clip',
    description: 'Razor: split a clip at a timeline time (seconds). Returns the ids of the left and right parts. Omit clipId to split every clip (optionally limited to trackIds) under that time.',
    inputSchema: { type: 'object', properties: { clipId: str(''), time: num('Timeline time in seconds'), trackIds: { type: 'array', items: { type: 'string' } } }, required: ['time'] },
    custom: (a) => (a.clipId ? call('splitClip', a) : call('splitAt', a)),
  },
  {
    name: 'delete_clips',
    description: 'Delete clips. ripple:true closes the gap on their tracks.',
    inputSchema: { type: 'object', properties: { clipIds: { type: 'array', items: { type: 'string' } }, ripple: { type: 'boolean' } }, required: ['clipIds'] },
    cmd: 'deleteClips',
  },
  {
    name: 'remove_ranges',
    description: 'Ripple-delete timeline time ranges (seconds) across tracks: cuts out the ranges and shifts everything after them left. Perfect for removing silences, mistakes, filler. Ranges are timeline times (convert from source time with: timeline = clip.start + (source - clip.in) / speed).',
    inputSchema: {
      type: 'object',
      properties: {
        ranges: { type: 'array', items: { type: 'object', properties: { start: { type: 'number' }, end: { type: 'number' } }, required: ['start', 'end'] } },
        trackIds: { type: 'array', items: { type: 'string' }, description: 'Limit to these tracks (default: all tracks, keeps sync)' },
      },
      required: ['ranges'],
    },
    cmd: 'removeRanges',
  },
  {
    name: 'duplicate_clip',
    description: 'Duplicate a clip (with its effects and keyframes) to a new start time / track (default: right after it).',
    inputSchema: { type: 'object', properties: { clipId: str(''), start: num(''), trackId: str('') }, required: ['clipId'] },
    cmd: 'duplicateClip',
  },
  {
    name: 'detach_audio',
    description: 'Separate the audio of a video clip onto an audio track (the video clip is muted).',
    inputSchema: { type: 'object', properties: { clipId: str('') }, required: ['clipId'] },
    cmd: 'detachAudio',
  },
  {
    name: 'set_keyframes',
    description: 'Animate a property with keyframes (After Effects-style). Keyframe times are seconds RELATIVE TO THE CLIP START. Properties: x, y, scale, rotation, opacity, volume, reveal (text, 0-100), fx.<effectId>.<param> (effect parameters). ease (applies from that keyframe to the next): linear, easeIn, easeOut, easeInOut, backOut, hold. An empty list removes the animation.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: str(''),
        property: str('e.g. scale, opacity, x, fx.fx_abc.radius'),
        keyframes: { type: 'array', items: { type: 'object', properties: { time: { type: 'number' }, value: {}, ease: { type: 'string' } }, required: ['time', 'value'] } },
      },
      required: ['clipId', 'property', 'keyframes'],
    },
    cmd: 'setKeyframes',
  },
  {
    name: 'add_effect',
    description:
      "Add an effect to a clip. Built-in: brightness, contrast, saturation, hue, blur, grayscale, sepia, invert, tint, dropShadow, glow, vignette, crop, chromaKey. " +
      "Colour grading LUT: type 'lut' with params {file: absolute path to a .cube file, intensity: 0-100}. " +
      "OpenFX plugin (installed on the user's computer, e.g. from DaVinci/Natron/BorisFX/RE:Vision): type 'ofx' with plugin = id from list_plugins and params by plugin parameter name (video/image clips only). " +
      'Returns the effect (with id) — use update_effect / set_keyframes (property fx.<id>.<param>) to adjust or animate numeric params.',
    inputSchema: {
      type: 'object',
      properties: {
        clipId: str(''),
        type: str("effect type, 'lut' or 'ofx'"),
        plugin: str("OpenFX plugin id (only for type 'ofx')"),
        params: { type: 'object', additionalProperties: true },
      },
      required: ['clipId', 'type'],
    },
    cmd: 'addEffect',
  },
  {
    name: 'list_plugins',
    description:
      'List OpenFX image-effect plugins installed on this computer (searched in the standard OFX folders plus folders the user added), with their parameters (name, type, default, min/max, choice options). ' +
      'Native After Effects / Premiere (.aex/.prm) plugins cannot be hosted; many vendors ship the same effects as OpenFX. Set rescan=true after installing new plugins.',
    inputSchema: { type: 'object', properties: { rescan: { type: 'boolean', description: 'Search plugin folders again' } } },
    cmd: 'listPlugins',
  },
  {
    name: 'set_plugin_folders',
    description: 'Replace the list of extra folders searched for OpenFX plugins (.ofx.bundle). Call list_plugins with rescan=true afterwards.',
    inputSchema: { type: 'object', properties: { folders: { type: 'array', items: { type: 'string' }, description: 'Absolute folder paths' } }, required: ['folders'] },
    cmd: 'setPluginFolders',
  },
  {
    name: 'update_effect',
    description: 'Change effect parameters or enable/disable it.',
    inputSchema: { type: 'object', properties: { clipId: str(''), effectId: str(''), params: { type: 'object', additionalProperties: true }, enabled: { type: 'boolean' } }, required: ['clipId', 'effectId'] },
    cmd: 'updateEffect',
  },
  {
    name: 'remove_effect',
    description: 'Remove an effect from a clip.',
    inputSchema: { type: 'object', properties: { clipId: str(''), effectId: str('') }, required: ['clipId', 'effectId'] },
    cmd: 'removeEffect',
  },
  {
    name: 'apply_preset',
    description: 'Apply an animation preset to a clip: fadeIn, fadeOut, fadeInOut, zoomIn, zoomOut, kenBurns, slideInLeft, slideInRight, slideInUp, popIn, spinIn, shake, typewriter (text only).',
    inputSchema: { type: 'object', properties: { clipId: str(''), preset: str('') }, required: ['clipId', 'preset'] },
    cmd: 'applyPreset',
  },
  {
    name: 'manage_tracks',
    description: 'Add, update (name / hidden / muted / locked) or remove a track.',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['add', 'update', 'remove'] }, kind: { type: 'string', enum: ['video', 'audio'] }, trackId: str(''), name: str(''), hidden: { type: 'boolean' }, muted: { type: 'boolean' }, locked: { type: 'boolean' } },
      required: ['action'],
    },
    custom: (a) => {
      const { action, ...rest } = a;
      return call(action === 'add' ? 'addTrack' : action === 'update' ? 'updateTrack' : 'removeTrack', rest);
    },
  },
  {
    name: 'add_marker',
    description: 'Add a timeline marker at a time (seconds) with an optional label.',
    inputSchema: { type: 'object', properties: { time: num(''), label: str('') }, required: ['time'] },
    cmd: 'addMarker',
  },
  {
    name: 'render_frame',
    description: 'Render the composited frame at a timeline time and return it as an image so you can SEE the edit (check framing, text placement, colours). Use it to verify your work.',
    inputSchema: { type: 'object', properties: { time: num('Timeline time in seconds'), maxWidth: num('Max image width (default 1024)') }, required: ['time'] },
    custom: async (a) => {
      const r = await call('renderFrame', { time: a.time, maxWidth: a.maxWidth || 1024 }, 60000);
      return { __image: r };
    },
  },
  {
    name: 'seek',
    description: 'Move the editor playhead to a time (seconds) so the user sees that point.',
    inputSchema: { type: 'object', properties: { time: num('') }, required: ['time'] },
    cmd: 'seek',
  },
  {
    name: 'undo',
    description: 'Undo the last edit (works for both user and Claude edits).',
    inputSchema: { type: 'object', properties: {} },
    cmd: 'undo',
  },
  {
    name: 'redo',
    description: 'Redo the last undone edit.',
    inputSchema: { type: 'object', properties: {} },
    cmd: 'redo',
  },
  {
    name: 'save_project',
    description: 'Save the project as a .cfproj file. Omit path to save to the current file (or Documents/<name>.cfproj).',
    inputSchema: { type: 'object', properties: { path: str('Absolute path ending in .cfproj') } },
    cmd: 'saveProject',
  },
  {
    name: 'open_project',
    description: 'Open a .cfproj project file.',
    inputSchema: { type: 'object', properties: { path: str('Absolute path') }, required: ['path'] },
    cmd: 'openProject',
  },
  {
    name: 'export_video',
    description: 'Render the timeline to a video file (mp4 H.264/AAC by default; .webm and .mov also supported). Waits up to ~50 s; for long renders it returns while still running — then poll export_status.',
    inputSchema: {
      type: 'object',
      properties: {
        path: str('Output path, e.g. C:/Users/me/Videos/out.mp4 (default: ~/Videos/<project>.mp4)'),
        crf: num('Quality (lower = better). 14 highest, 18 high (default), 23 standard, 28 small'),
        preset: { type: 'string', enum: ['veryfast', 'medium', 'slow'] },
        start: num('Range start (s)'),
        end: num('Range end (s)'),
      },
    },
    custom: async (a) => {
      const r = await call('exportVideo', a);
      for (let i = 0; i < 100; i++) {
        await sleep(500);
        const st = await call('exportStatus', {});
        if (st.state !== 'running') return { ...r, ...st };
      }
      return { ...r, ...(await call('exportStatus', {})), note: 'Still rendering — call export_status to check progress.' };
    },
  },
  {
    name: 'export_status',
    description: 'Progress of the current/last export (state: running | done | error | cancelled, progress 0-1).',
    inputSchema: { type: 'object', properties: {} },
    cmd: 'exportStatus',
  },
  {
    name: 'cancel_export',
    description: 'Cancel a running export.',
    inputSchema: { type: 'object', properties: {} },
    cmd: 'cancelExport',
  },
];

// ------------------------------------------------------------------ server
const server = new Server(
  { name: 'clipforge', version: '1.0.0' },
  {
    capabilities: { tools: {} },
    instructions:
      'ClipForge is a desktop video editor (Premiere-style timeline + After Effects-style keyframes/effects/text). ' +
      'Workflow: get_project → import_media → add_clip / add_text / effects / keyframes → render_frame to visually check → export_video. ' +
      'Times are seconds. Keyframe times are relative to the clip start. Positions are pixel offsets from frame centre. ' +
      'Every edit is undoable and visible live to the user in the app.',
  }
);

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
}));

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  const tool = TOOLS.find((t) => t.name === req.params.name);
  if (!tool) return { isError: true, content: [{ type: 'text', text: `Unknown tool ${req.params.name}` }] };
  const args = req.params.arguments || {};
  try {
    const result = tool.custom ? await tool.custom(args) : await call(tool.cmd, args, tool.timeout);
    if (result && result.__image) {
      const im = result.__image;
      return {
        content: [
          { type: 'image', data: im.data, mimeType: im.mimeType },
          { type: 'text', text: `Frame at ${im.time.toFixed(3)}s (${im.width}x${im.height})` },
        ],
      };
    }
    return { content: [{ type: 'text', text: JSON.stringify(result ?? { ok: true }, null, 1) }] };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: `Error: ${e.message || e}` }] };
  }
});

server.connect(new StdioServerTransport()).catch((e) => {
  process.stderr.write(String(e) + '\n');
  process.exit(1);
});
