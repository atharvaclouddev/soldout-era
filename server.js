import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createNodeDbAdapter } from './db.js';
import { ensureSchemaAndSeed } from './src/db-core.js';
import { handleApiRequest } from './src/api-handler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3500;
const dbAdapter = createNodeDbAdapter(process.env);

const app = express();
app.set('trust proxy', 1);
app.use(express.static(path.join(__dirname, 'public')));

// Bridge Express /api/* requests to the exact same Web-Standard handler used by Cloudflare Workers
app.all('/api/{*splat}', async (req, res) => {
  try {
    const proto = req.headers['x-forwarded-proto']?.split(',')[0]?.trim() || req.protocol || 'http';
    const host = req.headers['x-forwarded-host']?.split(',')[0]?.trim() || req.get('host') || `127.0.0.1:${PORT}`;
    const fullUrl = `${proto}://${host}${req.originalUrl}`;

    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === 'string') headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(', '));
    }

    let bodyInit;
    if (!['GET', 'HEAD'].includes(req.method.toUpperCase())) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      bodyInit = Buffer.concat(chunks);
    }

    const webReq = new Request(fullUrl, {
      method: req.method,
      headers,
      body: bodyInit
    });

    const webRes = await handleApiRequest(webReq, process.env, dbAdapter);

    res.status(webRes.status);
    webRes.headers.forEach((value, key) => {
      if (key.toLowerCase() === 'set-cookie') {
        res.append('Set-Cookie', value);
      } else {
        res.setHeader(key, value);
      }
    });

    const buf = Buffer.from(await webRes.arrayBuffer());
    res.send(buf);
  } catch (err) {
    console.error('API bridge error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

// SPA fallback
app.get('/{*splat}', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (!process.env.VERCEL && process.env.DISABLE_AUTO_LISTEN !== '1') {
  ensureSchemaAndSeed(dbAdapter, process.env)
    .then(() => {
      app.listen(PORT, () => {
        console.log(`SOLDOUT.ERA server listening on http://localhost:${PORT}`);
      });
    })
    .catch((err) => {
      console.error('Failed to start server:', err);
      process.exit(1);
    });
}

export default app;
