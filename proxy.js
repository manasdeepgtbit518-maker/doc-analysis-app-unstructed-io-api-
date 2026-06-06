const http  = require('http');
const https = require('https');
const fs    = require('fs');
const path  = require('path');
const os = require('os');
const { execFile } = require('child_process');

// ── Load .env from same directory ─────────────────────────────────
function loadEnv(envPath) {
  try {
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const idx = trimmed.indexOf('=');
      if (idx === -1) continue;
      const key = trimmed.slice(0, idx).trim();
      const val = trimmed.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (key && !(key in process.env)) process.env[key] = val;
    }
    console.log('  .env loaded from', envPath);
  } catch (_) {}
}
loadEnv(path.join(__dirname, '.env'));

const PORT        = 3000;
const STATIC_ROOT = __dirname;
const ENV_API_KEY      = process.env.UNSTRUCTURED_API_KEY || process.env.API_KEY || '';
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';

// ── Output directories ─────────────────────────────────────────────
const OUTPUTS_ROOT    = path.join(__dirname, 'outputs');
const LAYOUT_MAPS_DIR = path.join(OUTPUTS_ROOT, 'layout_maps');
const LAYOUT_SEG_DIR  = path.join(OUTPUTS_ROOT, 'layout_segmentation');
const JSON_DIR        = path.join(OUTPUTS_ROOT, 'json');

const SEGMENT_TYPES = [
  'Title', 'Header', 'Footer', 'NarrativeText', 'Text', 'UncategorizedText',
  'ListItem', 'BulletedText', 'Table', 'Image', 'Figure', 'FigureCaption',
  'Formula', 'CodeSnippet', 'PageBreak',
];

function ensureDirs() {
  [OUTPUTS_ROOT, LAYOUT_MAPS_DIR, LAYOUT_SEG_DIR, JSON_DIR].forEach(d => {
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });
  SEGMENT_TYPES.forEach(t => {
    const d = path.join(LAYOUT_SEG_DIR, t);
    if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
  });
  console.log('  Output dirs ready under', OUTPUTS_ROOT);
}
ensureDirs();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css' : 'text/css; charset=utf-8',
  '.js'  : 'application/javascript; charset=utf-8',
  '.json': 'application/json',
  '.ico' : 'image/x-icon',
};

const CORS = {
  'Access-Control-Allow-Origin' : '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': '*',
};

function safeFilename(str) {
  return str.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
}

http.createServer((req, res) => {
  const method = req.method;
  const url    = req.url.split('?')[0];

  if (method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  // ── expose env key to UI ───────────────────────────────────────
  if (method === 'GET' && url === '/env-key') {
    res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
    res.end(JSON.stringify({ hasKey: !!ENV_API_KEY, masked: ENV_API_KEY ? 'unst-' + '\u2022'.repeat(12) : '' }));
    return;
  }

  // ── proxy to Unstructured API ──────────────────────────────────
  if (method === 'POST' && url.endsWith('/proxy')) {
    const apiKey = req.headers['unstructured-api-key'] || req.headers['x-api-key'] || ENV_API_KEY;
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      console.log(`  PROXY  key=${apiKey.slice(0,8)}…  body=${body.length} bytes`);

      const options = {
        hostname: 'api.unstructuredapp.io',
        port    : 443,
        path    : '/general/v0/general',
        method  : 'POST',
        headers : {
          'host'                : 'api.unstructuredapp.io',
          'unstructured-api-key': apiKey,
          'content-type'        : req.headers['content-type'],
          'content-length'      : body.length,
          'accept'              : 'application/json',
        },
      };

      const apiReq = https.request(options, apiRes => {
        const out = [];
        apiRes.on('data', d => out.push(d));
        apiRes.on('end', () => {
          const buf = Buffer.concat(out);
          console.log(`  API    status=${apiRes.statusCode}  response=${buf.length} bytes`);
          res.writeHead(apiRes.statusCode, {
            ...CORS,
            'content-type': apiRes.headers['content-type'] || 'application/json',
          });
          res.end(buf);
        });
      });

      apiReq.on('error', err => {
        console.error('  API ERROR:', err.message);
        res.writeHead(502, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      });

      apiReq.write(body);
      apiReq.end();
    });
    req.on('error', err => {
      console.error('  REQ ERROR:', err.message);
      res.writeHead(400, CORS);
      res.end();
    });
    return;
  }

  // ── save layout map PNG ────────────────────────────────────────
  if (method === 'POST' && url === '/save-layout') {
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      try {
        const { filename, dataUrl } = JSON.parse(Buffer.concat(chunks).toString());
        const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
        const dest = path.join(LAYOUT_MAPS_DIR, safeFilename(filename));
        fs.writeFileSync(dest, Buffer.from(base64, 'base64'));
        console.log(`  SAVE layout_map → ${path.basename(dest)}`);
        res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        console.error('  SAVE layout ERROR:', err.message);
        res.writeHead(500, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── save segmentation crop PNG ─────────────────────────────────
  if (method === 'POST' && url === '/save-segment') {
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      try {
        const { type, filename, dataUrl } = JSON.parse(Buffer.concat(chunks).toString());
        const base64 = dataUrl.replace(/^data:image\/png;base64,/, '');
        const typeDir = SEGMENT_TYPES.includes(type)
          ? path.join(LAYOUT_SEG_DIR, type)
          : LAYOUT_SEG_DIR;
        const dest = path.join(typeDir, safeFilename(filename));
        fs.writeFileSync(dest, Buffer.from(base64, 'base64'));
        console.log(`  SAVE segment [${type}] → ${path.basename(dest)}`);
        res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        console.error('  SAVE segment ERROR:', err.message);
        res.writeHead(500, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── save JSON output ───────────────────────────────────────────
  if (method === 'POST' && url === '/save-json') {
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      try {
        const { filename, data } = JSON.parse(Buffer.concat(chunks).toString());
        const dest = path.join(JSON_DIR, safeFilename(filename));
        fs.writeFileSync(dest, JSON.stringify(data, null, 2));
        console.log(`  SAVE json → ${path.basename(dest)}`);
        res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch (err) {
        console.error('  SAVE json ERROR:', err.message);
        res.writeHead(500, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  












  // ── describe image element via Groq API ───────────────────────
  if (method === 'POST' && url === '/describe-image') {
    const chunks = [];
    req.on('data', d => chunks.push(d));
    req.on('end', () => {
      let body;
      try {
        body = Buffer.concat(chunks);
        console.log(`  DESCRIBE  incoming body size: ${body.length} bytes`);
        const { base64, elementType } = JSON.parse(body.toString());

        if (!GROQ_API_KEY) {
          console.error('  DESCRIBE  GROQ_API_KEY is not set');
          res.writeHead(503, { ...CORS, 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'GROQ_API_KEY not set in .env' }));
          return;
        }

        if (!base64) {
          console.error('  DESCRIBE  base64 field is empty');
          res.writeHead(400, { ...CORS, 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: 'base64 field is empty' }));
          return;
        }

        console.log(`  DESCRIBE  base64 length=${base64.length}  elementType=${elementType}`);

        const payload = JSON.stringify({
          model: 'meta-llama/llama-4-scout-17b-16e-instruct',
          max_tokens: 1000,
          messages: [{
            role: 'user',
            content: [
              {
                type: 'image_url',
                image_url: { url: `data:image/png;base64,${base64}` },
              },
              {
                type: 'text',
                text: `This is a cropped region (type: "${elementType}") extracted from a document by Unstructured.io. ` +
                      'Please provide a concise but thorough description of this visual element. ' +
                      'If it is a chart or diagram, describe its structure, labels, and key data points. ' +
                      'If it is a flowchart, describe the steps and flow. ' +
                      'If it is a photo or illustration, describe what is depicted. ' +
                      'Keep the description under 150 words.',
              },
            ],
          }],
        });

        const options = {
          hostname: 'api.groq.com',
          port    : 443,
          path    : '/openai/v1/chat/completions',
          method  : 'POST',
          headers : {
            'content-type'  : 'application/json',
            'content-length': Buffer.byteLength(payload),
            'authorization' : `Bearer ${GROQ_API_KEY}`,
          },
        };

        console.log(`  DESCRIBE  sending ${Buffer.byteLength(payload)} bytes to Groq…`);

        const apiReq = https.request(options, apiRes => {
          const out = [];
          apiRes.on('data', d => out.push(d));
          apiRes.on('end', () => {
            try {
              const raw = Buffer.concat(out).toString();
              console.log(`  DESCRIBE  Groq status=${apiRes.statusCode}  response=${raw.slice(0, 300)}`);
              const data = JSON.parse(raw);
              const description = data.choices?.[0]?.message?.content?.trim() || null;
              console.log(`  DESCRIBE  [${elementType}] → ${description ? description.slice(0, 80) + '…' : 'NULL'}`);
              res.writeHead(200, { ...CORS, 'content-type': 'application/json' });
              res.end(JSON.stringify({ description }));
            } catch (err) {
              console.error('  DESCRIBE  parse error:', err.message);
              res.writeHead(500, { ...CORS, 'content-type': 'application/json' });
              res.end(JSON.stringify({ error: err.message }));
            }
          });
        });

        apiReq.on('error', err => {
          console.error('  GROQ ERROR:', err.message);
          res.writeHead(502, { ...CORS, 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: err.message }));
        });

        apiReq.write(payload);
        apiReq.end();

      } catch (err) {
        console.error('  DESCRIBE parse ERROR:', err.message, '  body size:', body?.length);
        res.writeHead(400, { ...CORS, 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
      }
    });
    return;
  }

  // ── render pages/slides to PNG previews ─────────────────────────
  if (method === 'POST' && url === '/render-pages') {
    const boundaryMatch = (req.headers['content-type'] || '').match(/boundary=(.+)$/);

    if (!boundaryMatch) {
      res.writeHead(400, { ...CORS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'Missing multipart boundary' }));
      return;
    }

    const boundary = '--' + boundaryMatch[1];
    const chunks = [];

    req.on('data', d => chunks.push(d));

    req.on('end', async () => {
      try {
        const body = Buffer.concat(chunks);

        const parts = body.toString('binary').split(boundary);

        let fileBuffer = null;
        let filename = 'upload.bin';

        for (const part of parts) {
          if (part.includes('filename=')) {
            const filenameMatch = part.match(/filename="(.+?)"/);

            if (filenameMatch) {
              filename = filenameMatch[1];
            }

            const start = part.indexOf('\r\n\r\n');

            if (start !== -1) {
              const filePart = part.slice(start + 4, part.lastIndexOf('\r\n'));

              fileBuffer = Buffer.from(filePart, 'binary');
            }
          }
        }

        if (!fileBuffer) {
          throw new Error('No uploaded file found');
        }

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'render-'));

        const inputPath = path.join(tmpDir, filename);

        fs.writeFileSync(inputPath, fileBuffer);

        const ext = path.extname(filename).toLowerCase();

        // image passthrough
        if (['.png', '.jpg', '.jpeg'].includes(ext)) {
          const base64 = fileBuffer.toString('base64');

          res.writeHead(200, {
            ...CORS,
            'content-type': 'application/json'
          });

          res.end(JSON.stringify({
            pages: [
              {
                page: 1,
                dataUrl: `data:image/png;base64,${base64}`
              }
            ]
          }));

          return;
        }

        // convert office docs to pdf
        let pdfPath = inputPath;

        if (['.ppt', '.pptx', '.doc', '.docx'].includes(ext)) {
          await new Promise((resolve, reject) => {
            execFile(
              'soffice',
              [
                '--headless',
                '--convert-to',
                'pdf',
                '--outdir',
                tmpDir,
                inputPath
              ],
              (err) => {
                if (err) reject(err);
                else resolve();
              }
            );
          });

          pdfPath = inputPath.replace(ext, '.pdf');
        }

        // render first page using pdftoppm
        const outputBase = path.join(tmpDir, 'page');

       await new Promise((resolve, reject) => {
        execFile(
          'pdftoppm',
          [
            '-png',
            pdfPath,
            outputBase
          ],
          (err) => {
            if (err) reject(err);
            else resolve();
          }
        );
      });

        const files = fs
          .readdirSync(tmpDir)
          .filter(f => f.startsWith('page') && f.endsWith('.png'))
          .sort((a, b) => {
            const na = parseInt(a.match(/(\d+)/)?.[1] || 0);
            const nb = parseInt(b.match(/(\d+)/)?.[1] || 0);
            return na - nb;
          });

        const pages = files.map((file, idx) => {
          const buf = fs.readFileSync(path.join(tmpDir, file));
          return {
            page: idx + 1,
            dataUrl: `data:image/png;base64,${buf.toString('base64')}`
          };
        });

        res.writeHead(200, {
          ...CORS,
          'content-type': 'application/json'
        });

        res.end(JSON.stringify({ pages }));

      } catch (err) {
        console.error('  RENDER ERROR:', err);

        res.writeHead(500, {
          ...CORS,
          'content-type': 'application/json'
        });

        res.end(JSON.stringify({
          error: err.message
        }));
      }
    });

    return;
  }

  // ── static files ───────────────────────────────────────────────
  let filePath = url === '/' ? '/index.html' : url;
  if (filePath.endsWith('/')) filePath += 'index.html';

  const fullPath = path.join(STATIC_ROOT, filePath);
  if (!fullPath.startsWith(STATIC_ROOT)) {
    res.writeHead(403); res.end(); return;
  }

  const srcFallback = path.join(STATIC_ROOT, 'src', filePath);

  function serveFile(fpath) {
    fs.readFile(fpath, (err, data) => {
      if (err) {
        if (fpath === fullPath && srcFallback.startsWith(STATIC_ROOT)) {
          serveFile(srcFallback);
          return;
        }
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('Not found: ' + filePath);
        return;
      }
      const ext  = path.extname(fpath);
      const mime = MIME[ext] || 'application/octet-stream';
      res.writeHead(200, { ...CORS, 'content-type': mime, 'cache-control': 'no-store' });
      res.end(data);
      console.log(`  200  ${fpath.replace(STATIC_ROOT, '')}`);
    });
  }

  serveFile(fullPath);

}).listen(PORT, () => {
  console.log(`\n  Unstructured.io Analyzer`);
  console.log(`  Open: http://localhost:${PORT}`);
  console.log(`  Outputs: ${OUTPUTS_ROOT}\n`);
});