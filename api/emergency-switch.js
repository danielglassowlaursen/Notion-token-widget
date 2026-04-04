/**
 * Emergency Model Switch API
 * 
 * POST /api/emergency-switch
 * Body: { model: "anthropic/claude-sonnet-4-20250514", action: "emergency"|"restore" }
 * 
 * Switches the OpenClaw default model via CLI command.
 * Includes safety: rate limiting, validation, logging.
 */

import { exec } from 'child_process';
import { promisify } from 'util';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { join } from 'path';

const execAsync = promisify(exec);

// Valid models that can be switched to
const VALID_MODELS = [
  'anthropic/claude-opus-4-6',
  'anthropic/claude-sonnet-4-20250514',
];

// Rate limiting: minimum 5 minutes between switches
const COOLDOWN_MS = 5 * 60 * 1000;

// State file for tracking switches
const STATE_FILE = join(import.meta.dirname || '.', '..', '.killswitch-state.json');

function loadState() {
  try {
    if (existsSync(STATE_FILE)) {
      return JSON.parse(readFileSync(STATE_FILE, 'utf-8'));
    }
  } catch (e) {}
  return { lastSwitch: null, switchLog: [], currentModel: null };
}

function saveState(state) {
  try {
    writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    console.error('Failed to save killswitch state:', e.message);
  }
}

export default async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { model, action } = req.body || {};

  // Validate model
  if (!model || !VALID_MODELS.includes(model)) {
    return res.status(400).json({
      error: 'Invalid model',
      validModels: VALID_MODELS
    });
  }

  // Validate action
  if (!action || !['emergency', 'restore'].includes(action)) {
    return res.status(400).json({ error: 'Invalid action. Use "emergency" or "restore".' });
  }

  // Rate limiting
  const state = loadState();
  if (state.lastSwitch && (Date.now() - state.lastSwitch) < COOLDOWN_MS) {
    const remaining = Math.ceil((COOLDOWN_MS - (Date.now() - state.lastSwitch)) / 1000);
    return res.status(429).json({
      error: 'Rate limited',
      message: `Cooldown active. Try again in ${remaining} seconds.`,
      retryAfter: remaining
    });
  }

  try {
    // Verify openclaw is accessible
    const { stdout: versionOut } = await execAsync('openclaw --version 2>&1').catch(() => ({ stdout: '' }));
    if (!versionOut) {
      return res.status(503).json({
        error: 'OpenClaw not accessible',
        message: 'Cannot reach openclaw CLI. Is it installed?'
      });
    }

    // Execute model switch
    console.log(`[KILLSWITCH] ${action}: Switching to ${model}`);
    const { stdout, stderr } = await execAsync(`openclaw models set ${model} 2>&1`, {
      timeout: 15000 // 15s timeout
    });

    // Verify switch
    const { stdout: verifyOut } = await execAsync('openclaw models 2>&1', { timeout: 10000 });
    const switchedOk = verifyOut.includes(model.split('/').pop());

    // Update state
    state.lastSwitch = Date.now();
    state.currentModel = model;
    state.switchLog = state.switchLog || [];
    state.switchLog.push({
      time: Date.now(),
      action,
      model,
      success: switchedOk,
      output: (stdout || '').slice(0, 200)
    });
    // Keep last 50 entries
    if (state.switchLog.length > 50) {
      state.switchLog = state.switchLog.slice(-50);
    }
    saveState(state);

    const modelShort = model.split('/').pop().replace('claude-', '').replace(/-/g, ' ');

    res.json({
      success: true,
      action,
      message: `Switched to ${modelShort}`,
      newModel: model,
      verified: switchedOk,
      cooldownSeconds: COOLDOWN_MS / 1000
    });

  } catch (error) {
    console.error('[KILLSWITCH] Error:', error.message);

    // Log failure
    state.switchLog = state.switchLog || [];
    state.switchLog.push({
      time: Date.now(),
      action,
      model,
      success: false,
      error: error.message
    });
    saveState(state);

    res.status(500).json({
      error: 'Failed to switch model',
      message: error.message
    });
  }
}
