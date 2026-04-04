#!/usr/bin/env node
/**
 * Neural Ops Token Widget — Lightweight API Server
 * 
 * Serves the static widget AND provides API endpoints for:
 * - POST /api/emergency-switch — Switch OpenClaw model (kill switch)
 * - GET  /api/status — Current model and kill switch state
 * 
 * Usage: node server.js [--port 3847]
 */

import http from 'http';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';
import { promisify } from 'util';

const execAsync = promisify(exec);
const __dirname = dirname(fileURLToPath(import.meta.url));

// Parse args
const PORT = parseInt(process.argv.find((a, i) => process.argv[i - 1] === '--port') || '3847');

// Import the emergency switch handler
const emergencySwitchModule = await import('./api/emergency-switch.js');
const emergencySwitchHandler = emergencySwitchModule.default;

// Serve
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  // ═══ API ROUTES ═══

  if (url.pathname === '/api/emergency-switch') {
    // Parse body for POST
    if (req.method === 'POST') {
      let body = '';
      req.on('data', chunk => body += chunk);
      req.on('end', async () => {
        try {
          req.body = body ? JSON.parse(body) : {};
        } catch (e) {
          req.body = {};
        }
        // Wrap res for json helper
        const origEnd = res.end.bind(res);
        res.json = (data) => {
          res.setHeader('Content-Type', 'application/json');
          origEnd(JSON.stringify(data));
        };
        res.status = (code) => { res.statusCode = code; return res; };
        await emergencySwitchHandler(req, res);
      });
      return;
    }
    // OPTIONS for CORS
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(200);
      res.end();
      return;
    }
  }

  if (url.pathname === '/api/status') {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Access-Control-Allow-Origin', '*');
    try {
      const { stdout } = await execAsync('openclaw models 2>&1', { timeout: 10000 });
      const defaultMatch = stdout.match(/Default\s*:\s*(.+)/);
      const fallbackMatch = stdout.match(/Fallbacks.*:\s*(.+)/);

      const stateFile = join(__dirname, '.killswitch-state.json');
      let state = {};
      if (existsSync(stateFile)) {
        state = JSON.parse(readFileSync(stateFile, 'utf-8'));
      }

      res.writeHead(200);
      res.end(JSON.stringify({
        defaultModel: defaultMatch ? defaultMatch[1].trim() : 'unknown',
        fallbacks: fallbackMatch ? fallbackMatch[1].trim() : 'none',
        killswitch: {
          lastSwitch: state.lastSwitch || null,
          currentModel: state.currentModel || null,
          recentSwitches: (state.switchLog || []).slice(-5)
        }
      }));
    } catch (e) {
      res.writeHead(500);
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // ═══ STATIC FILES ═══

  if (url.pathname === '/' || url.pathname === '/index.html') {
    const htmlPath = join(__dirname, 'index.html');
    if (existsSync(htmlPath)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.writeHead(200);
      res.end(readFileSync(htmlPath));
    } else {
      res.writeHead(404);
      res.end('Not found');
    }
    return;
  }

  // 404
  res.writeHead(404);
  res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`⚡ Neural Ops server running on http://localhost:${PORT}`);
  console.log(`   Widget: http://localhost:${PORT}/`);
  console.log(`   API:    http://localhost:${PORT}/api/status`);
  console.log(`   Switch: POST http://localhost:${PORT}/api/emergency-switch`);
});
