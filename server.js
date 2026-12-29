const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const db = require('./db');

const PORT = Number(process.env.PORT) || 3456;
const PUBLIC_DIR = path.join(__dirname, 'public');
const chatClients = new Map(); // userId -> Set<ServerResponse>

function pushChatEvent(userId, eventName, payload) {
  const clients = chatClients.get(Number(userId));
  if (!clients || clients.size === 0) return;
  const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const res of clients) {
    try {
      res.write(frame);
    } catch {
      clients.delete(res);
    }
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, data, extraHeaders = {}) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    ...extraHeaders,
  });
  res.end(payload);
}

function parseCookies(req) {
  const header = req.headers.cookie || '';
  const cookies = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) cookies[key] = decodeURIComponent(val);
  }
  return cookies;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function getSessionUser(req) {
  const cookies = parseCookies(req);
  const token = cookies.sid;
  if (!token) return null;

  const row = db
    .prepare(`
      SELECT u.id, u.email, u.name, u.role, s.expires_at
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token = ?
    `)
    .get(token);

  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }

  return { id: row.id, email: row.email, name: row.name, role: row.role, token };
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function isValidHttpUrl(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function nameFromEmail(email) {
  const local = email.split('@')[0] || 'Editor';
  return local
    .replace(/[._-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim();
}

function getVideoWithComments(videoId) {
  const video = db
    .prepare(`
      SELECT
        v.*,
        u.email AS editor_email,
        u.name AS editor_name
      FROM videos v
      JOIN users u ON u.id = v.editor_id
      WHERE v.id = ?
    `)
    .get(videoId);

  if (!video) return null;

  const comments = db
    .prepare(`
      SELECT
        c.id,
        c.video_id,
        c.body,
        c.created_at,
        u.id AS author_id,
        u.name AS author_name,
        u.email AS author_email,
        u.role AS author_role
      FROM comments c
      JOIN users u ON u.id = c.author_id
      WHERE c.video_id = ?
      ORDER BY c.created_at ASC, c.id ASC
    `)
    .all(videoId);

  return {
    ...video,
    is_reviewed: Boolean(video.is_reviewed),
    is_paid: Boolean(video.is_paid),
    comments,
  };
}

// --- EMBEDDED_ASSETS_START ---
const EMBEDDED_ASSETS = {"/index.html": "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n  <meta charset=\"UTF-8\" />\n  <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0, viewport-fit=cover\" />\n  <meta name=\"theme-color\" content=\"#0d1b2a\" />\n  <meta name=\"apple-mobile-web-app-capable\" content=\"yes\" />\n  <meta name=\"apple-mobile-web-app-status-bar-style\" content=\"black-translucent\" />\n  <meta name=\"apple-mobile-web-app-title\" content=\"CutCheck\" />\n  <link rel=\"manifest\" href=\"/manifest.webmanifest\" />\n  <link rel=\"icon\" href=\"/icon.svg\" type=\"image/svg+xml\" />\n  <title>CutCheck \u2014 Video Review &amp; Payout Studio</title>\n  <link rel=\"preconnect\" href=\"https://fonts.googleapis.com\" />\n  <link rel=\"preconnect\" href=\"https://fonts.gstatic.com\" crossorigin />\n  <link href=\"https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&family=JetBrains+Mono:wght@500;600;700&family=Space+Grotesk:wght@700;800&display=swap\" rel=\"stylesheet\" />\n  <link rel=\"stylesheet\" href=\"/styles.css\" />\n</head>\n<body>\n  <div class=\"bg-aurora\" aria-hidden=\"true\"></div>\n  <div class=\"grain-overlay\" aria-hidden=\"true\"></div>\n  <div id=\"app\"></div>\n  <div id=\"toast-container\" class=\"toast-container\" aria-live=\"polite\"></div>\n  <script src=\"/app.js\"></script>\n</body>\n</html>\n", "/styles.css": ":root {\n  /* Neon Dusk Palette (#020024 & #00D4FF) */\n  --c-020024: #020024;\n  --c-00d4ff: #00d4ff;\n\n  --bg: #020024;\n  --glass: linear-gradient(145deg, rgba(2, 12, 48, 0.82), rgba(2, 0, 36, 0.90));\n  --glass-strong: rgba(2, 0, 36, 0.94);\n  --glass-subtle: rgba(2, 16, 54, 0.72);\n  --glass-hover: rgba(4, 28, 82, 0.82);\n\n  --border: rgba(0, 212, 255, 0.18);\n  --border-strong: rgba(0, 212, 255, 0.32);\n  --border-glow: rgba(0, 212, 255, 0.42);\n\n  --ink: #f4fbff;\n  --ink-secondary: #d4f3ff;\n  --ink-muted: #7ec8e3;\n\n  --accent: #00d4ff;\n  --accent-solid: #0094c6;\n  --accent-hover: #00d4ff;\n  --accent-soft: rgba(0, 212, 255, 0.18);\n  --accent-border: rgba(0, 212, 255, 0.55);\n\n  --emerald: #4ade80;\n  --emerald-solid: #16a34a;\n  --emerald-soft: rgba(22, 163, 74, 0.18);\n  --emerald-border: rgba(74, 222, 128, 0.40);\n\n  --amber: #fbbf24;\n  --amber-soft: rgba(245, 158, 11, 0.16);\n  --amber-border: rgba(251, 191, 36, 0.40);\n\n  --rose: #fb7185;\n  --rose-soft: rgba(244, 63, 94, 0.16);\n  --rose-border: rgba(251, 113, 133, 0.40);\n\n  --radius-sm: 12px;\n  --radius-md: 18px;\n  --radius-lg: 24px;\n\n  --shadow-glass:\n    0 14px 38px rgba(0, 4, 18, 0.42),\n    inset 0 1px 1px rgba(255, 255, 255, 0.36),\n    inset 0 -1px 1px rgba(255, 255, 255, 0.08);\n  --shadow-lg:\n    0 28px 72px rgba(0, 4, 18, 0.72),\n    inset 0 1px 1px rgba(255, 255, 255, 0.34);\n}\n\n* {\n  box-sizing: border-box;\n}\n\nhtml {\n  scroll-behavior: smooth;\n}\n\nhtml, body {\n  margin: 0;\n  padding: 0;\n  min-height: 100%;\n  background: #020024;\n  color: var(--ink);\n  font-family: 'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif;\n  font-size: 14px;\n  line-height: 1.45;\n  -webkit-font-smoothing: antialiased;\n  overflow-x: hidden;\n  cursor: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='22' viewBox='0 0 22 22'%3E%3Cpath d='M4 2.5L17.5 11.2L10.8 12.6L8.2 19L4 2.5Z' fill='%23020024' stroke='%2300d4ff' stroke-width='1.5' stroke-linejoin='round'/%3E%3C/svg%3E\") 4 2, auto;\n}\n\na, button, [role=\"button\"], select, input[type=\"checkbox\"], .video-title, .check-label, .kpi-card {\n  cursor: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='24' height='24' viewBox='0 0 24 24'%3E%3Ccircle cx='12' cy='12' r='8' fill='rgba(0,212,255,0.16)' stroke='%2300d4ff' stroke-width='1.5'/%3E%3Ccircle cx='12' cy='12' r='2.5' fill='%23f4fbff'/%3E%3C/svg%3E\") 12 12, pointer;\n}\n\n/* Blurred Neon Dusk Multi-Glow Background Layer */\n.bg-aurora {\n  position: fixed;\n  inset: -12%;\n  z-index: 0;\n  pointer-events: none;\n  background:\n    radial-gradient(circle at 14% 18%, rgba(0, 212, 255, 0.18), transparent 45%),\n    radial-gradient(circle at 86% 82%, rgba(0, 212, 255, 0.16), transparent 48%),\n    radial-gradient(circle at 52% 48%, rgba(2, 18, 66, 0.75), transparent 62%),\n    linear-gradient(145deg, #020024 0%, #020c32 52%, #011838 100%);\n  filter: blur(55px);\n}\n\n/* Guaranteed Visible Film-Grain Texture Overlay (populated via canvas + SVG fallback) */\n.grain-overlay {\n  position: fixed;\n  inset: 0;\n  z-index: 999;\n  pointer-events: none;\n  opacity: 0.16;\n  mix-blend-mode: screen;\n  background-repeat: repeat;\n  background-size: 160px 160px;\n}\n\n#app {\n  position: relative;\n  z-index: 1;\n}\n\nh1, h2, h3, .brand-name, .kpi-value, .section-title, .video-title, .drawer-title, .hero-title {\n  font-family: 'Space Grotesk', 'Inter', sans-serif;\n  letter-spacing: -0.03em;\n}\n\n@keyframes textPopUp {\n  0% {\n    opacity: 0;\n    transform: translateY(22px) scale(0.95);\n  }\n  70% {\n    opacity: 1;\n    transform: translateY(-3px) scale(1.015);\n  }\n  100% {\n    opacity: 1;\n    transform: translateY(0) scale(1);\n  }\n}\n\n.pop-text {\n  animation: textPopUp 0.65s cubic-bezier(0.34, 1.56, 0.64, 1) both;\n}\n\nbutton, input, select, textarea {\n  font-family: inherit;\n  font-size: inherit;\n}\n\na {\n  color: #7de2ff;\n  text-decoration: none;\n}\n\na:hover {\n  text-decoration: underline;\n}\n\n/* Liquid Glass + Subtle Float + Spring Pop */\n@keyframes subtleFloat {\n  0%, 100% { transform: translateY(0px); }\n  50% { transform: translateY(-4px); }\n}\n\n.glass-panel {\n  position: relative;\n  background: var(--glass);\n  backdrop-filter: blur(28px) saturate(160%);\n  -webkit-backdrop-filter: blur(28px) saturate(160%);\n  border: 1px solid var(--border);\n  box-shadow: var(--shadow-glass);\n}\n\n.glow-item {\n  position: relative;\n  overflow: hidden;\n  transition:\n    transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1),\n    border-color 0.2s ease,\n    box-shadow 0.22s ease,\n    background 0.22s ease;\n}\n\n.glow-item::before {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  pointer-events: none;\n  opacity: 0;\n  transition: opacity 0.24s ease;\n  background: radial-gradient(\n    260px circle at var(--mx, 50%) var(--my, 50%),\n    rgba(0, 212, 255, 0.08),\n    rgba(0, 212, 255, 0.03) 45%,\n    transparent 75%\n  );\n  z-index: 0;\n}\n\n.glow-item:hover::before {\n  opacity: 1;\n}\n\n.glow-item:hover {\n  border-color: var(--border-glow);\n  box-shadow:\n    0 14px 34px rgba(0, 12, 40, 0.45),\n    inset 0 1px 1px rgba(255, 255, 255, 0.16);\n}\n\n.glow-item > * {\n  position: relative;\n  z-index: 1;\n}\n\n/* Full-Screen Bold Entering Scene */\n.auth-shell {\n  min-height: 100vh;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 36px 28px;\n}\n\n.auth-stage {\n  width: 100%;\n  max-width: 1200px;\n  display: grid;\n  grid-template-columns: 1.15fr 0.85fr;\n  align-items: center;\n  gap: 44px;\n}\n\n.hero-side {\n  display: flex;\n  flex-direction: column;\n  gap: 22px;\n}\n\n.hero-eyebrow {\n  display: inline-flex;\n  align-items: center;\n  gap: 8px;\n  width: fit-content;\n  padding: 7px 14px;\n  border-radius: 999px;\n  background: rgba(0, 212, 255, 0.14);\n  border: 1px solid rgba(0, 212, 255, 0.45);\n  color: #00d4ff;\n  font-size: 12px;\n  font-weight: 800;\n  letter-spacing: 0.10em;\n  text-transform: uppercase;\n}\n\n.hero-title {\n  margin: 0;\n  font-size: clamp(44px, 5.4vw, 72px);\n  font-weight: 800;\n  line-height: 0.98;\n  color: #ffffff;\n}\n\n.hero-title .neon-accent {\n  background: linear-gradient(90deg, #00d4ff 0%, #8be9ff 100%);\n  -webkit-background-clip: text;\n  background-clip: text;\n  color: transparent;\n}\n\n.hero-lead {\n  margin: 0;\n  font-size: 18px;\n  line-height: 1.5;\n  color: var(--ink-secondary);\n  max-width: 540px;\n}\n\n.hero-highlights {\n  display: grid;\n  grid-template-columns: repeat(3, minmax(0, 1fr));\n  gap: 12px;\n  margin-top: 6px;\n}\n\n.hero-pill-card {\n  padding: 16px;\n  border-radius: var(--radius-md);\n}\n\n.hero-pill-num {\n  font-family: 'JetBrains Mono', monospace;\n  font-size: 13px;\n  font-weight: 700;\n  color: #00d4ff;\n  margin-bottom: 6px;\n}\n\n.hero-pill-title {\n  font-family: 'Space Grotesk', sans-serif;\n  font-size: 15px;\n  font-weight: 700;\n  color: #ffffff;\n}\n\n.auth-card {\n  width: 100%;\n  border-radius: var(--radius-lg);\n  padding: 40px;\n}\n\n.auth-card-title {\n  margin: 14px 0 6px;\n  font-size: 28px;\n  font-weight: 800;\n}\n\n.auth-card .input {\n  padding: 13px 14px;\n  font-size: 15px;\n}\n\n.auth-card .btn-full {\n  padding: 14px 18px;\n  font-size: 15px;\n}\n\n@media (max-width: 960px) {\n  .auth-stage {\n    grid-template-columns: 1fr;\n    gap: 28px;\n  }\n  .hero-highlights {\n    grid-template-columns: 1fr;\n  }\n}\n\n.brand-row {\n  display: flex;\n  align-items: center;\n  gap: 12px;\n}\n\n.brand-mark {\n  width: 38px;\n  height: 38px;\n  border-radius: 12px;\n  background: linear-gradient(135deg, #0094c6, #005e7c);\n  color: #eefaff;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  font-family: 'Space Grotesk', sans-serif;\n  font-weight: 700;\n  font-size: 16px;\n  letter-spacing: -0.03em;\n  border: 1px solid rgba(255, 255, 255, 0.35);\n  box-shadow: 0 8px 22px rgba(0, 148, 198, 0.45), inset 0 1px 1px rgba(255, 255, 255, 0.35);\n}\n\n.brand-name {\n  font-size: 21px;\n  font-weight: 700;\n  color: var(--ink);\n}\n\n.auth-subtitle {\n  margin: 10px 0 24px;\n  color: var(--ink-muted);\n  font-size: 13.5px;\n}\n\n.role-tabs {\n  display: grid;\n  grid-template-columns: 1fr 1fr;\n  gap: 6px;\n  padding: 5px;\n  background: rgba(4, 15, 22, 0.65);\n  backdrop-filter: blur(20px);\n  border-radius: var(--radius-sm);\n  border: 1px solid var(--border);\n  margin-bottom: 22px;\n}\n\n.role-tab {\n  border: 1px solid transparent;\n  background: transparent;\n  padding: 9px 12px;\n  border-radius: 8px;\n  font-weight: 700;\n  font-size: 13px;\n  color: var(--ink-muted);\n  cursor: pointer;\n  transition: transform 0.24s cubic-bezier(0.34, 1.56, 0.64, 1), all 0.16s ease;\n}\n\n.role-tab:hover {\n  color: var(--ink);\n  background: rgba(0, 94, 124, 0.32);\n  transform: scale(1.02);\n}\n\n.role-tab.active {\n  background: linear-gradient(135deg, #031e54, #020f36);\n  color: #ffffff;\n  border-color: rgba(0, 212, 255, 0.55);\n  box-shadow: 0 4px 14px rgba(2, 0, 36, 0.7), inset 0 1px 0 rgba(0, 212, 255, 0.25);\n}\n\n.field {\n  margin-bottom: 14px;\n}\n\n.field label {\n  display: block;\n  font-size: 11.5px;\n  font-weight: 700;\n  text-transform: uppercase;\n  letter-spacing: 0.06em;\n  color: var(--ink-secondary);\n  margin-bottom: 6px;\n}\n\n.input, .textarea, .select {\n  width: 100%;\n  padding: 10px 12px;\n  border: 1px solid var(--border);\n  border-radius: var(--radius-sm);\n  background: rgba(4, 15, 22, 0.56);\n  backdrop-filter: blur(16px);\n  color: var(--ink);\n  transition: border-color 0.15s ease, box-shadow 0.15s ease, background 0.15s ease;\n}\n\n.input::placeholder, .textarea::placeholder {\n  color: #5b8da3;\n}\n\n.input:focus, .textarea:focus, .select:focus {\n  outline: none;\n  border-color: #0094c6;\n  background: rgba(0, 18, 66, 0.72);\n  box-shadow: 0 0 0 3px rgba(0, 148, 198, 0.32);\n}\n\n.select option {\n  background: #001242;\n  color: var(--ink);\n}\n\n.textarea {\n  resize: vertical;\n  min-height: 80px;\n}\n\n/* Liquid Glass Buttons with Spring Pop */\n.btn {\n  position: relative;\n  overflow: hidden;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 7px;\n  padding: 9px 16px;\n  border-radius: var(--radius-sm);\n  border: 1px solid transparent;\n  backdrop-filter: blur(18px) saturate(160%);\n  font-weight: 700;\n  font-size: 13px;\n  cursor: pointer;\n  transition:\n    transform 0.26s cubic-bezier(0.34, 1.56, 0.64, 1),\n    border-color 0.18s ease,\n    box-shadow 0.2s ease,\n    background 0.2s ease;\n  white-space: nowrap;\n}\n\n.btn::before {\n  content: \"\";\n  position: absolute;\n  inset: 0;\n  pointer-events: none;\n  opacity: 0;\n  transition: opacity 0.2s ease;\n  background: radial-gradient(\n    140px circle at var(--mx, 50%) var(--my, 50%),\n    rgba(255, 255, 255, 0.11),\n    transparent 70%\n  );\n}\n\n.btn:hover:not(:disabled)::before {\n  opacity: 1;\n}\n\n.btn:hover:not(:disabled) {\n  transform: translateY(-2px) scale(1.03);\n}\n\n.btn:active:not(:disabled) {\n  transform: scale(0.98);\n}\n\n.btn:disabled {\n  opacity: 0.55;\n  cursor: not-allowed;\n}\n\n.btn-primary {\n  background: linear-gradient(135deg, #041f56, #020e33);\n  color: #f4fbff;\n  border-color: rgba(0, 212, 255, 0.45);\n  box-shadow: 0 8px 22px rgba(2, 0, 36, 0.72), inset 0 1px 1px rgba(0, 212, 255, 0.24);\n}\n\n.btn-primary:hover:not(:disabled) {\n  background: linear-gradient(135deg, #062b73, #03174d);\n  border-color: rgba(0, 212, 255, 0.85);\n  box-shadow: 0 10px 28px rgba(0, 212, 255, 0.28), inset 0 1px 1px rgba(0, 212, 255, 0.35);\n}\n\n.btn-secondary {\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.14), rgba(255, 255, 255, 0.04));\n  border-color: var(--border-strong);\n  color: var(--ink-secondary);\n  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.26);\n}\n\n.btn-secondary:hover:not(:disabled) {\n  background: linear-gradient(135deg, rgba(0, 148, 198, 0.48), rgba(0, 94, 124, 0.68));\n  border-color: var(--border-glow);\n  color: var(--ink);\n}\n\n.btn-ghost {\n  background: transparent;\n  color: var(--ink-muted);\n  padding: 7px 10px;\n}\n\n.btn-ghost:hover:not(:disabled) {\n  background: rgba(0, 148, 198, 0.22);\n  color: var(--ink);\n}\n\n.btn-danger {\n  background: rgba(244, 63, 94, 0.22);\n  color: #fecdd3;\n  border-color: var(--rose-border);\n}\n\n.btn-danger:hover:not(:disabled) {\n  background: rgba(244, 63, 94, 0.38);\n  border-color: #fda4af;\n}\n\n.btn-sm {\n  padding: 6px 12px;\n  font-size: 12.5px;\n}\n\n.btn-full {\n  width: 100%;\n}\n\n/* Topbar */\n.topbar {\n  position: sticky;\n  top: 0;\n  z-index: 20;\n  background: rgba(4, 15, 22, 0.72);\n  backdrop-filter: blur(26px) saturate(180%);\n  -webkit-backdrop-filter: blur(26px) saturate(180%);\n  border-bottom: 1px solid var(--border);\n}\n\n.topbar-inner {\n  max-width: 1240px;\n  margin: 0 auto;\n  padding: 13px 24px;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 16px;\n}\n\n.user-cluster {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  flex-wrap: wrap;\n}\n\n.unread-dot {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 20px;\n  height: 20px;\n  padding: 0 5px;\n  border-radius: 999px;\n  background: #0094c6;\n  color: #eefaff;\n  font-size: 11px;\n  font-weight: 800;\n  font-family: 'JetBrains Mono', monospace;\n}\n\n.user-pill {\n  display: flex;\n  align-items: center;\n  gap: 9px;\n  padding: 5px 12px 5px 6px;\n  background: rgba(0, 94, 124, 0.34);\n  backdrop-filter: blur(18px);\n  border: 1px solid var(--border);\n  border-radius: 999px;\n}\n\n.avatar {\n  width: 26px;\n  height: 26px;\n  border-radius: 50%;\n  background: linear-gradient(135deg, #0094c6, #005e7c);\n  color: var(--ink);\n  border: 1px solid rgba(255, 255, 255, 0.35);\n  font-weight: 700;\n  font-size: 11px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  flex-shrink: 0;\n}\n\n.user-meta {\n  display: flex;\n  align-items: center;\n  gap: 7px;\n  font-size: 12.5px;\n}\n\n.role-badge {\n  font-size: 10.5px;\n  font-weight: 700;\n  text-transform: uppercase;\n  letter-spacing: 0.05em;\n  padding: 2px 7px;\n  border-radius: 999px;\n  border: 1px solid transparent;\n}\n\n.role-badge.owner {\n  background: rgba(0, 148, 198, 0.30);\n  color: #eefaff;\n  border-color: var(--accent-border);\n}\n\n.role-badge.editor {\n  background: var(--emerald-soft);\n  color: var(--emerald);\n  border-color: var(--emerald-border);\n}\n\n.container {\n  max-width: 1240px;\n  margin: 0 auto;\n  padding: 26px 24px 96px;\n}\n\n/* Symmetrical Page Sections */\n.section-block {\n  margin-bottom: 24px;\n}\n\n.section-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  margin-bottom: 12px;\n}\n\n.section-title {\n  margin: 0;\n  font-size: 12.5px;\n  font-weight: 700;\n  text-transform: uppercase;\n  letter-spacing: 0.09em;\n  color: var(--ink-muted);\n}\n\n.page-header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 16px;\n  margin-bottom: 22px;\n  padding: 20px 24px;\n  border-radius: var(--radius-md);\n}\n\n.page-title {\n  margin: 0;\n  font-size: 32px;\n  font-weight: 800;\n}\n\n.page-subtitle {\n  margin: 5px 0 0;\n  color: var(--ink-muted);\n  font-size: 13.5px;\n}\n\n/* Symmetrical 5-Column Floating + Popping KPI Grid */\n.kpi-grid {\n  display: grid;\n  grid-template-columns: repeat(5, minmax(0, 1fr));\n  gap: 12px;\n}\n\n.kpi-card {\n  border-radius: var(--radius-md);\n  padding: 16px 18px;\n  display: flex;\n  flex-direction: column;\n  justify-content: space-between;\n  min-height: 114px;\n  text-align: left;\n  cursor: pointer;\n  color: var(--ink);\n  font-family: inherit;\n  animation: subtleFloat 5.5s ease-in-out infinite;\n}\n\n.kpi-card:nth-child(2) { animation-delay: 0.5s; }\n.kpi-card:nth-child(3) { animation-delay: 1.0s; }\n.kpi-card:nth-child(4) { animation-delay: 1.5s; }\n.kpi-card:nth-child(5) { animation-delay: 2.0s; }\n\n.kpi-card:hover {\n  animation-play-state: paused;\n  transform: translateY(-5px) scale(1.03);\n}\n\n.kpi-card.active-kpi {\n  border-color: #7de2ff;\n  background: linear-gradient(145deg, rgba(0, 148, 198, 0.42), rgba(0, 94, 124, 0.55));\n  box-shadow: 0 12px 30px rgba(0, 148, 198, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.35);\n}\n\n.kpi-label {\n  font-size: 11.5px;\n  font-weight: 700;\n  text-transform: uppercase;\n  letter-spacing: 0.06em;\n  color: var(--ink-muted);\n}\n\n.kpi-value {\n  font-size: 30px;\n  font-weight: 700;\n  display: flex;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: 8px;\n  margin-top: 6px;\n}\n\n.kpi-sub {\n  font-size: 11.5px;\n  font-weight: 600;\n  color: var(--ink-muted);\n  font-family: 'JetBrains Mono', monospace;\n}\n\n.kpi-cta {\n  margin-top: 8px;\n  font-size: 11.5px;\n  font-weight: 700;\n  color: #9be8ff;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n}\n\n.kpi-card.warn .kpi-value { color: var(--amber); }\n.kpi-card.good .kpi-value { color: var(--emerald); }\n.kpi-card.rose .kpi-value { color: var(--rose); }\n\n/* Symmetrical Editor Submit Card */\n.submit-card {\n  border-radius: var(--radius-md);\n  padding: 22px;\n}\n\n.form-grid-even {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 14px;\n}\n\n/* Symmetrical Liquid-Glass Toolbar */\n.toolbar {\n  border-radius: var(--radius-md);\n  padding: 14px 16px;\n  display: grid;\n  grid-template-columns: 1fr auto;\n  align-items: center;\n  gap: 14px;\n}\n\n.filter-pills {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.filter-pill {\n  position: relative;\n  overflow: hidden;\n  border: 1px solid rgba(255, 255, 255, 0.22);\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.12), rgba(255, 255, 255, 0.03));\n  backdrop-filter: blur(22px) saturate(190%);\n  color: var(--ink-secondary);\n  border-radius: 999px;\n  padding: 6px 13px;\n  font-size: 12px;\n  font-weight: 700;\n  cursor: pointer;\n  box-shadow: inset 0 1px 1px rgba(255, 255, 255, 0.28);\n  transition: transform 0.26s cubic-bezier(0.34, 1.56, 0.64, 1), all 0.18s ease;\n}\n\n.filter-pill:hover {\n  transform: translateY(-2px) scale(1.05);\n  border-color: rgba(255, 255, 255, 0.65);\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.22), rgba(0, 148, 198, 0.25));\n  color: var(--ink);\n  box-shadow: 0 8px 20px rgba(0, 148, 198, 0.28), inset 0 1px 1px rgba(255, 255, 255, 0.42);\n}\n\n.filter-pill.active {\n  background: linear-gradient(135deg, rgba(255, 255, 255, 0.28), rgba(0, 148, 198, 0.48));\n  border-color: rgba(255, 255, 255, 0.72);\n  color: #ffffff;\n  box-shadow: 0 6px 18px rgba(0, 148, 198, 0.35), inset 0 1px 1px rgba(255, 255, 255, 0.5);\n}\n\n.toolbar-controls {\n  display: grid;\n  grid-auto-flow: column;\n  gap: 10px;\n  align-items: center;\n}\n\n.toolbar-controls .input {\n  width: 210px;\n  padding: 8px 11px;\n  font-size: 13px;\n}\n\n.toolbar-controls .select {\n  width: 175px;\n  padding: 8px 11px;\n  font-size: 13px;\n}\n\n/* Symmetrical Numerical Video List */\n.video-table-wrap {\n  border-radius: var(--radius-md);\n  overflow: hidden;\n}\n\n.video-table-header {\n  display: grid;\n  grid-template-columns: 54px minmax(260px, 2fr) 120px 130px 130px 180px;\n  align-items: center;\n  gap: 14px;\n  padding: 13px 18px;\n  background: rgba(4, 15, 22, 0.55);\n  border-bottom: 1px solid var(--border);\n  font-size: 11px;\n  font-weight: 700;\n  text-transform: uppercase;\n  letter-spacing: 0.08em;\n  color: var(--ink-muted);\n}\n\n.video-table-header > div:nth-child(n+3) {\n  text-align: center;\n}\n\n.video-list {\n  display: flex;\n  flex-direction: column;\n}\n\n.video-row {\n  display: grid;\n  grid-template-columns: 54px minmax(260px, 2fr) 120px 130px 130px 180px;\n  align-items: center;\n  gap: 14px;\n  padding: 16px 18px;\n  border-bottom: 1px solid var(--border);\n}\n\n.video-row:hover {\n  transform: scale(1.006);\n  background: rgba(0, 148, 198, 0.14);\n}\n\n.video-row:last-child {\n  border-bottom: 0;\n}\n\n.row-index {\n  width: 36px;\n  height: 36px;\n  border-radius: 11px;\n  background: linear-gradient(135deg, rgba(0, 148, 198, 0.35), rgba(0, 94, 124, 0.50));\n  border: 1px solid var(--border-strong);\n  color: var(--ink);\n  font-family: 'JetBrains Mono', monospace;\n  font-size: 13px;\n  font-weight: 700;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25);\n}\n\n.video-main {\n  min-width: 0;\n}\n\n.video-title-line {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.video-title {\n  font-size: 16px;\n  font-weight: 700;\n  color: var(--ink);\n  cursor: pointer;\n}\n\n.video-title:hover {\n  color: #7de2ff;\n  text-decoration: underline;\n}\n\n.video-meta {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  flex-wrap: wrap;\n  margin-top: 4px;\n  font-size: 12px;\n  color: var(--ink-muted);\n}\n\n.editor-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  color: var(--ink-secondary);\n  font-weight: 600;\n}\n\n.video-notes {\n  margin-top: 5px;\n  font-size: 12.5px;\n  color: var(--ink-muted);\n  display: -webkit-box;\n  -webkit-line-clamp: 1;\n  -webkit-box-orient: vertical;\n  overflow: hidden;\n}\n\n.comment-preview {\n  margin-top: 7px;\n  padding: 6px 10px;\n  background: rgba(0, 148, 198, 0.16);\n  border-left: 2px solid #0094c6;\n  border-radius: 6px;\n  font-size: 12px;\n  color: var(--ink-secondary);\n}\n\n.col-center {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  justify-content: center;\n  gap: 5px;\n}\n\n.action-pair {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n\n/* Badges */\n.badge {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  padding: 4px 10px;\n  border-radius: 999px;\n  font-size: 11.5px;\n  font-weight: 700;\n  border: 1px solid transparent;\n  backdrop-filter: blur(12px);\n}\n\n.badge-reviewed {\n  background: var(--emerald-soft);\n  color: var(--emerald);\n  border-color: var(--emerald-border);\n}\n\n.badge-pending {\n  background: var(--amber-soft);\n  color: var(--amber);\n  border-color: var(--amber-border);\n}\n\n.badge-paid {\n  background: var(--emerald-soft);\n  color: var(--emerald);\n  border-color: var(--emerald-border);\n}\n\n.badge-unpaid {\n  background: var(--rose-soft);\n  color: var(--rose);\n  border-color: var(--rose-border);\n}\n\n.badge-neutral {\n  background: rgba(0, 94, 124, 0.35);\n  color: var(--ink-secondary);\n  border-color: var(--border);\n}\n\n/* Custom Checkboxes */\n.check-control {\n  display: flex;\n  flex-direction: column;\n  align-items: center;\n  gap: 3px;\n}\n\n.check-label {\n  display: inline-flex;\n  align-items: center;\n  gap: 7px;\n  cursor: pointer;\n  font-weight: 700;\n  font-size: 12.5px;\n  color: var(--ink-secondary);\n  user-select: none;\n  transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);\n}\n\n.check-label:hover {\n  transform: scale(1.05);\n  color: var(--ink);\n}\n\n.check-label input[type=\"checkbox\"] {\n  appearance: none;\n  -webkit-appearance: none;\n  width: 19px;\n  height: 19px;\n  border: 1.5px solid var(--border-strong);\n  border-radius: 6px;\n  background: rgba(4, 15, 22, 0.72);\n  display: inline-grid;\n  place-content: center;\n  cursor: pointer;\n  transition: all 0.18s ease;\n  margin: 0;\n}\n\n.check-label input[type=\"checkbox\"]::before {\n  content: \"\";\n  width: 10px;\n  height: 10px;\n  transform: scale(0);\n  transition: transform 0.14s cubic-bezier(0.34, 1.56, 0.64, 1);\n  clip-path: polygon(14% 44%, 0 65%, 50% 100%, 100% 16%, 80% 0%, 43% 62%);\n  background: #fff;\n}\n\n.check-label.review-check input[type=\"checkbox\"]:checked {\n  background: #0094c6;\n  border-color: #7de2ff;\n  box-shadow: 0 0 14px rgba(0, 148, 198, 0.65);\n}\n\n.check-label.paid-check input[type=\"checkbox\"]:checked {\n  background: var(--emerald-solid);\n  border-color: var(--emerald);\n  box-shadow: 0 0 14px rgba(74, 222, 128, 0.55);\n}\n\n.check-label input[type=\"checkbox\"]:checked::before {\n  transform: scale(1);\n}\n\n.check-sub {\n  font-size: 11px;\n  color: var(--ink-muted);\n}\n\n/* Empty State */\n.empty-state {\n  padding: 56px 24px;\n  text-align: center;\n  color: var(--ink-muted);\n}\n\n.empty-state h3 {\n  margin: 0 0 6px;\n  color: var(--ink);\n  font-size: 17px;\n}\n\n/* Video Review Drawer */\n.drawer-backdrop {\n  position: fixed;\n  inset: 0;\n  background: rgba(0, 0, 24, 0.72);\n  backdrop-filter: blur(10px);\n  z-index: 50;\n  display: flex;\n  justify-content: flex-end;\n}\n\n.drawer {\n  width: 100%;\n  max-width: 650px;\n  height: 100%;\n  background: linear-gradient(160deg, rgba(0, 42, 68, 0.90), rgba(0, 14, 48, 0.95));\n  backdrop-filter: blur(30px) saturate(180%);\n  -webkit-backdrop-filter: blur(30px) saturate(180%);\n  border-left: 1px solid var(--border-strong);\n  box-shadow: var(--shadow-lg);\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;\n  animation: slideIn 0.2s cubic-bezier(0.22, 1, 0.36, 1);\n}\n\n@keyframes slideIn {\n  from { transform: translateX(28px); opacity: 0.7; }\n  to { transform: translateX(0); opacity: 1; }\n}\n\n.drawer-header {\n  padding: 18px 22px;\n  border-bottom: 1px solid var(--border);\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 14px;\n}\n\n.drawer-title {\n  margin: 0;\n  font-size: 18px;\n  font-weight: 700;\n}\n\n.drawer-body {\n  padding: 20px 22px;\n  overflow-y: auto;\n  flex: 1;\n  display: flex;\n  flex-direction: column;\n  gap: 18px;\n}\n\n.video-preview-box {\n  border: 1px solid var(--border);\n  border-radius: var(--radius-md);\n  overflow: hidden;\n  background: #040f16;\n}\n\n.video-iframe {\n  width: 100%;\n  aspect-ratio: 16 / 9;\n  border: 0;\n  display: block;\n}\n\n.drive-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 10px 14px;\n  background: rgba(0, 94, 124, 0.32);\n  border-top: 1px solid var(--border);\n}\n\n.drive-url-text {\n  font-family: 'JetBrains Mono', monospace;\n  font-size: 11.5px;\n  color: var(--ink-muted);\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.drawer-controls {\n  display: grid;\n  grid-template-columns: repeat(3, minmax(0, 1fr));\n  gap: 12px;\n  padding: 14px;\n  background: rgba(0, 94, 124, 0.28);\n  border: 1px solid var(--border);\n  border-radius: var(--radius-md);\n  align-items: center;\n}\n\n.comments-section h4 {\n  margin: 0 0 12px;\n  font-family: 'Space Grotesk', sans-serif;\n  font-size: 13px;\n  font-weight: 700;\n  text-transform: uppercase;\n  letter-spacing: 0.06em;\n  color: var(--ink-muted);\n}\n\n.comment-list {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  margin-bottom: 14px;\n}\n\n.comment-item {\n  padding: 11px 13px;\n  border-radius: var(--radius-sm);\n  border: 1px solid var(--border);\n  background: rgba(0, 18, 66, 0.55);\n}\n\n.comment-item.owner {\n  background: rgba(0, 94, 124, 0.36);\n  border-color: var(--accent-border);\n}\n\n.comment-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  margin-bottom: 5px;\n  font-size: 12px;\n}\n\n.comment-author {\n  font-weight: 700;\n  color: var(--ink);\n  display: flex;\n  align-items: center;\n  gap: 7px;\n}\n\n.comment-time {\n  color: var(--ink-muted);\n  font-size: 11.5px;\n}\n\n.comment-body {\n  font-size: 13.5px;\n  color: var(--ink-secondary);\n  white-space: pre-wrap;\n}\n\n.comment-form {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n\n/* Floating Corner Circular Chat Launcher & Pop-Out Liquid Widget */\n.chat-fab {\n  position: fixed;\n  bottom: 26px;\n  right: 26px;\n  z-index: 60;\n  width: 64px;\n  height: 64px;\n  border-radius: 50%;\n  border: 1px solid rgba(165, 238, 255, 0.55);\n  background: linear-gradient(135deg, rgba(0, 148, 198, 0.85), rgba(0, 94, 124, 0.92));\n  backdrop-filter: blur(22px) saturate(180%);\n  color: #eefaff;\n  font-size: 24px;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  cursor: pointer;\n  box-shadow:\n    0 14px 36px rgba(0, 148, 198, 0.45),\n    inset 0 1px 1px rgba(255, 255, 255, 0.40);\n  animation: subtleFloat 4.2s ease-in-out infinite;\n  transition:\n    transform 0.28s cubic-bezier(0.34, 1.56, 0.64, 1),\n    box-shadow 0.22s ease,\n    border-color 0.2s ease;\n}\n\n.chat-fab:hover {\n  animation-play-state: paused;\n  transform: translateY(-4px) scale(1.08);\n  border-color: #ffffff;\n  box-shadow:\n    0 18px 44px rgba(0, 148, 198, 0.65),\n    inset 0 1px 1px rgba(255, 255, 255, 0.55);\n}\n\n.chat-fab-badge {\n  position: absolute;\n  top: -3px;\n  right: -3px;\n  min-width: 22px;\n  height: 22px;\n  padding: 0 6px;\n  border-radius: 999px;\n  background: #eefaff;\n  color: #000022;\n  font-family: 'JetBrains Mono', monospace;\n  font-size: 11px;\n  font-weight: 800;\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  border: 2px solid #000022;\n}\n\n.chat-popover {\n  position: fixed;\n  bottom: 102px;\n  right: 26px;\n  z-index: 59;\n  width: min(760px, calc(100vw - 32px));\n  height: min(560px, calc(100vh - 130px));\n  border-radius: var(--radius-lg);\n  background: linear-gradient(155deg, rgba(0, 42, 68, 0.90), rgba(0, 14, 48, 0.94));\n  backdrop-filter: blur(30px) saturate(180%);\n  -webkit-backdrop-filter: blur(30px) saturate(180%);\n  border: 1px solid var(--border-strong);\n  box-shadow: var(--shadow-lg);\n  display: flex;\n  flex-direction: column;\n  overflow: hidden;\n  animation: popUp 0.24s cubic-bezier(0.34, 1.56, 0.64, 1);\n}\n\n@keyframes popUp {\n  from { transform: translateY(18px) scale(0.94); opacity: 0; }\n  to { transform: translateY(0) scale(1); opacity: 1; }\n}\n\n.chat-layout {\n  display: grid;\n  grid-template-columns: 220px 1fr;\n  flex: 1;\n  min-height: 0;\n}\n\n.chat-threads {\n  border-right: 1px solid var(--border);\n  background: rgba(4, 15, 22, 0.55);\n  overflow-y: auto;\n  padding: 12px;\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.chat-thread-btn {\n  width: 100%;\n  text-align: left;\n  border: 1px solid transparent;\n  background: transparent;\n  color: var(--ink-secondary);\n  padding: 10px 11px;\n  border-radius: var(--radius-sm);\n  cursor: pointer;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  transition: transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1), all 0.16s ease;\n}\n\n.chat-thread-btn:hover {\n  background: rgba(0, 148, 198, 0.22);\n  border-color: var(--border);\n  color: var(--ink);\n  transform: translateX(3px);\n}\n\n.chat-thread-btn.active {\n  background: rgba(0, 148, 198, 0.36);\n  border-color: var(--border-glow);\n  color: var(--ink);\n}\n\n.chat-main {\n  display: flex;\n  flex-direction: column;\n  min-height: 0;\n}\n\n.chat-messages {\n  flex: 1;\n  overflow-y: auto;\n  padding: 16px 18px;\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n}\n\n.chat-bubble {\n  max-width: 80%;\n  padding: 10px 14px;\n  border-radius: 16px;\n  font-size: 13.5px;\n  line-height: 1.45;\n  border: 1px solid var(--border);\n}\n\n.chat-bubble.mine {\n  align-self: flex-end;\n  background: linear-gradient(135deg, rgba(0, 148, 198, 0.78), rgba(0, 94, 124, 0.90));\n  border-color: var(--accent-border);\n  color: #eefaff;\n  border-bottom-right-radius: 4px;\n}\n\n.chat-bubble.theirs {\n  align-self: flex-start;\n  background: rgba(0, 18, 66, 0.78);\n  color: var(--ink-secondary);\n  border-bottom-left-radius: 4px;\n}\n\n.video-mention-chip {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n  margin-bottom: 6px;\n  padding: 4px 10px;\n  border-radius: 8px;\n  background: rgba(4, 15, 22, 0.65);\n  border: 1px solid var(--border-strong);\n  color: #eefaff;\n  font-size: 11.5px;\n  font-weight: 700;\n  cursor: pointer;\n  transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1), all 0.15s ease;\n}\n\n.video-mention-chip:hover {\n  border-color: #ffffff;\n  background: #0094c6;\n  transform: scale(1.04);\n}\n\n.chat-bubble-meta {\n  font-size: 10.5px;\n  color: var(--ink-muted);\n  margin-top: 4px;\n}\n\n.chat-compose-wrap {\n  padding: 10px 14px 12px;\n  border-top: 1px solid var(--border);\n  background: rgba(4, 15, 22, 0.65);\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.chat-video-picker {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n}\n\n.chat-video-picker .select {\n  padding: 6px 10px;\n  font-size: 12px;\n}\n\n.chat-compose {\n  display: flex;\n  gap: 8px;\n}\n\n/* Error & Toast */\n.error-banner {\n  background: var(--rose-soft);\n  color: #fecdd3;\n  border: 1px solid var(--rose-border);\n  padding: 10px 12px;\n  border-radius: var(--radius-sm);\n  font-size: 13px;\n  margin-bottom: 14px;\n}\n\n.toast-container {\n  position: fixed;\n  bottom: 24px;\n  left: 24px;\n  z-index: 80;\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.toast {\n  background: rgba(0, 94, 124, 0.90);\n  backdrop-filter: blur(22px);\n  border: 1px solid var(--border-glow);\n  color: var(--ink);\n  padding: 10px 15px;\n  border-radius: var(--radius-sm);\n  font-size: 13px;\n  font-weight: 600;\n  box-shadow: var(--shadow-glass);\n  animation: fadeUp 0.2s cubic-bezier(0.34, 1.56, 0.64, 1);\n}\n\n@keyframes fadeUp {\n  from { transform: translateY(10px) scale(0.96); opacity: 0; }\n  to { transform: translateY(0) scale(1); opacity: 1; }\n}\n\n@media (max-width: 1020px) {\n  .kpi-grid {\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n  }\n  .toolbar {\n    grid-template-columns: 1fr;\n  }\n  .toolbar-controls {\n    grid-auto-flow: row;\n    grid-template-columns: 1fr;\n  }\n  .toolbar-controls .input,\n  .toolbar-controls .select {\n    width: 100%;\n  }\n  .video-table-header {\n    display: none;\n  }\n  .video-row {\n    grid-template-columns: 42px 1fr;\n    gap: 12px;\n  }\n  .col-center {\n    grid-column: 2;\n    align-items: flex-start;\n  }\n  .form-grid-even {\n    grid-template-columns: 1fr;\n  }\n  .drawer-controls {\n    grid-template-columns: 1fr;\n  }\n  .chat-layout {\n    grid-template-columns: 1fr;\n  }\n  .chat-threads {\n    border-right: 0;\n    border-bottom: 1px solid var(--border);\n    max-height: 120px;\n  }\n}\n\n@media (max-width: 640px) {\n  .container {\n    padding: 16px 14px 96px;\n  }\n  .topbar-inner {\n    padding: 11px 14px;\n  }\n  .user-meta span:nth-child(2) {\n    display: none;\n  }\n  .chat-fab {\n    bottom: 18px;\n    right: 16px;\n    width: 56px;\n    height: 56px;\n  }\n  .chat-popover {\n    bottom: 84px;\n    right: 12px;\n    width: calc(100vw - 24px);\n    height: calc(100vh - 106px);\n  }\n}\n\n/* High-Velocity Workflow Accelerators */\n.payout-strip {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));\n  gap: 12px;\n}\n\n.payout-card {\n  border-radius: var(--radius-md);\n  padding: 14px 16px;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n}\n\n.verdict-group {\n  display: flex;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.verdict-pill {\n  padding: 6px 12px;\n  border-radius: 999px;\n  border: 1px solid var(--border);\n  background: rgba(4, 15, 22, 0.52);\n  color: var(--ink-secondary);\n  font-size: 12px;\n  font-weight: 700;\n  cursor: pointer;\n  transition: transform 0.2s cubic-bezier(0.34, 1.56, 0.64, 1), all 0.16s ease;\n}\n\n.verdict-pill:hover {\n  transform: scale(1.05);\n  border-color: var(--border-glow);\n}\n\n.verdict-pill.active-approved {\n  background: var(--emerald-soft);\n  color: var(--emerald);\n  border-color: var(--emerald-border);\n}\n\n.verdict-pill.active-revision {\n  background: var(--amber-soft);\n  color: var(--amber);\n  border-color: var(--amber-border);\n}\n\n.verdict-pill.active-pending {\n  background: var(--accent-soft);\n  color: var(--ink);\n  border-color: var(--accent-border);\n}\n\n.quick-chips {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n  margin-bottom: 8px;\n}\n\n.quick-chip {\n  padding: 4px 10px;\n  border-radius: 999px;\n  border: 1px solid var(--border);\n  background: rgba(0, 94, 124, 0.26);\n  color: var(--ink-secondary);\n  font-size: 11.5px;\n  font-weight: 600;\n  cursor: pointer;\n  transition: transform 0.18s cubic-bezier(0.34, 1.56, 0.64, 1), all 0.15s ease;\n}\n\n.quick-chip:hover {\n  transform: scale(1.05);\n  border-color: var(--border-glow);\n  background: rgba(0, 148, 198, 0.36);\n  color: var(--ink);\n}\n\n.kbd {\n  display: inline-block;\n  padding: 1px 5px;\n  border-radius: 4px;\n  border: 1px solid var(--border-strong);\n  background: rgba(4, 15, 22, 0.65);\n  font-family: 'JetBrains Mono', monospace;\n  font-size: 10px;\n  color: var(--ink-muted);\n}\n", "/app.js": "const state = {\n  user: null,\n  loading: true,\n  authMode: 'owner', // 'owner' | 'editor'\n  authError: '',\n  videos: [],\n  stats: { total: 0, reviewed: 0, unreviewed: 0, paid: 0, unpaid: 0, unpaid_amount: 0, paid_amount: 0 },\n  editors: [],\n  filter: 'all',\n  sort: 'newest',\n  editorId: 'all',\n  search: '',\n  activeVideo: null,\n  submittingVideo: false,\n  postingComment: false,\n  // Real-time chat state\n  chatOpen: false,\n  chatThreads: [],\n  chatUnreadTotal: 0,\n  chatPeer: null,\n  chatMessages: [],\n  chatVideoId: '',\n  sendingMessage: false,\n};\n\nlet chatEventSource = null;\n\nconst appEl = document.getElementById('app');\nconst toastContainer = document.getElementById('toast-container');\n\n// Generate crisp repeating film-grain texture on canvas so it is always visible\n(function initGrainTexture() {\n  const overlay = document.querySelector('.grain-overlay');\n  if (!overlay) return;\n  const size = 160;\n  const canvas = document.createElement('canvas');\n  canvas.width = size;\n  canvas.height = size;\n  const ctx = canvas.getContext('2d');\n  if (!ctx) return;\n  const img = ctx.createImageData(size, size);\n  const data = img.data;\n  for (let i = 0; i < data.length; i += 4) {\n    const shade = Math.random() > 0.5 ? 255 : 0;\n    const alpha = Math.floor(Math.random() * 110);\n    data[i] = shade;\n    data[i + 1] = shade;\n    data[i + 2] = shade;\n    data[i + 3] = alpha;\n  }\n  ctx.putImageData(img, 0, 0);\n  overlay.style.backgroundImage = `url(${canvas.toDataURL('image/png')})`;\n})();\n\n// Cursor light-up tracking on glow-items, buttons, and chat FAB\ndocument.addEventListener('pointermove', (e) => {\n  const target = e.target.closest('.glow-item, .btn, .chat-fab');\n  if (!target) return;\n  const rect = target.getBoundingClientRect();\n  target.style.setProperty('--mx', `${e.clientX - rect.left}px`);\n  target.style.setProperty('--my', `${e.clientY - rect.top}px`);\n});\n\nfunction esc(str) {\n  return String(str ?? '')\n    .replace(/&/g, '&amp;')\n    .replace(/</g, '&lt;')\n    .replace(/>/g, '&gt;')\n    .replace(/\"/g, '&quot;')\n    .replace(/'/g, '&#39;');\n}\n\nfunction showToast(message) {\n  const el = document.createElement('div');\n  el.className = 'toast';\n  el.textContent = message;\n  toastContainer.appendChild(el);\n  setTimeout(() => el.remove(), 3400);\n}\n\nfunction initials(name) {\n  const parts = String(name || '?').trim().split(/\\s+/);\n  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();\n  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();\n}\n\nfunction formatMoney(val) {\n  if (val === null || val === undefined || val === '') return '';\n  const num = Number(val);\n  if (!Number.isFinite(num)) return '';\n  return `$${num.toLocaleString(undefined, { minimumFractionDigits: num % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;\n}\n\nfunction formatTime(iso) {\n  if (!iso) return '';\n  const d = new Date(iso);\n  if (Number.isNaN(d.getTime())) return '';\n  const diffSec = Math.floor((Date.now() - d.getTime()) / 1000);\n  if (diffSec < 60) return 'Just now';\n  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;\n  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;\n  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });\n}\n\nfunction extractDrivePreviewUrl(url) {\n  if (!url) return null;\n  try {\n    const u = new URL(url);\n    if (!u.hostname.includes('drive.google.com')) return null;\n    const fileMatch = u.pathname.match(/\\/file\\/d\\/([^/]+)/);\n    if (fileMatch && fileMatch[1]) {\n      return `https://drive.google.com/file/d/${fileMatch[1]}/preview`;\n    }\n    const idParam = u.searchParams.get('id');\n    if (idParam) {\n      return `https://drive.google.com/file/d/${idParam}/preview`;\n    }\n    return null;\n  } catch {\n    return null;\n  }\n}\n\nasync function api(url, options = {}) {\n  const res = await fetch(url, {\n    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },\n    ...options,\n  });\n  const data = await res.json().catch(() => ({}));\n  if (!res.ok) {\n    throw new Error(data.error || `Request failed (${res.status})`);\n  }\n  return data;\n}\n\nfunction connectChatStream() {\n  disconnectChatStream();\n  if (!state.user) return;\n  chatEventSource = new EventSource('/api/chat/stream');\n  chatEventSource.addEventListener('chat_message', async (event) => {\n    try {\n      const { message } = JSON.parse(event.data);\n      const isMine = message.sender_id === state.user.id;\n      const peerId = isMine ? message.recipient_id : message.sender_id;\n\n      if (state.chatOpen && state.chatPeer && state.chatPeer.id === peerId) {\n        if (!state.chatMessages.some((m) => m.id === message.id)) {\n          state.chatMessages.push(message);\n        }\n        render();\n        scrollChatToBottom();\n      } else if (!isMine) {\n        showToast(`New message from ${message.sender_name}`);\n      }\n      await refreshChatThreads();\n      render();\n      if (state.chatOpen) scrollChatToBottom();\n    } catch (err) {\n      console.error('Chat stream error:', err);\n    }\n  });\n}\n\nfunction disconnectChatStream() {\n  if (chatEventSource) {\n    chatEventSource.close();\n    chatEventSource = null;\n  }\n}\n\nfunction scrollChatToBottom() {\n  requestAnimationFrame(() => {\n    const box = document.getElementById('chat-messages-box');\n    if (box) box.scrollTop = box.scrollHeight;\n  });\n}\n\nasync function refreshChatThreads() {\n  if (!state.user) return;\n  try {\n    const data = await api('/api/chat/threads');\n    state.chatThreads = data.threads;\n    state.chatUnreadTotal = data.total_unread;\n  } catch (err) {\n    console.error(err);\n  }\n}\n\nasync function openChatDrawer(peerId = null) {\n  state.chatOpen = true;\n  await refreshChatThreads();\n\n  let targetId = peerId;\n  if (!targetId && state.chatPeer) targetId = state.chatPeer.id;\n  if (!targetId && state.chatThreads.length > 0) targetId = state.chatThreads[0].id;\n\n  if (targetId) {\n    await selectChatPeer(targetId);\n  } else {\n    state.chatPeer = null;\n    state.chatMessages = [];\n    render();\n  }\n}\n\nasync function selectChatPeer(peerId) {\n  try {\n    const data = await api(`/api/chat/messages?peerId=${peerId}`);\n    state.chatPeer = data.peer;\n    state.chatMessages = data.messages;\n    await refreshChatThreads();\n    render();\n    scrollChatToBottom();\n  } catch (err) {\n    showToast(err.message);\n  }\n}\n\nasync function loadSession() {\n  state.loading = true;\n  render();\n  try {\n    const { user } = await api('/api/me');\n    state.user = user;\n    if (user) {\n      await Promise.all([refreshDashboard(), refreshChatThreads()]);\n      connectChatStream();\n    }\n  } catch (err) {\n    console.error(err);\n  } finally {\n    state.loading = false;\n    render();\n  }\n}\n\nasync function refreshDashboard() {\n  const params = new URLSearchParams({\n    filter: state.filter,\n    sort: state.sort,\n    editorId: state.editorId,\n    q: state.search,\n  });\n  const requests = [api(`/api/videos?${params.toString()}`)];\n  if (state.user && state.user.role === 'owner') {\n    requests.push(api('/api/editors'));\n  }\n  const [videoData, editorData] = await Promise.all(requests);\n  state.videos = videoData.videos;\n  state.stats = videoData.stats;\n  if (editorData) {\n    state.editors = editorData.editors;\n  }\n}\n\nasync function openVideoDrawer(videoId) {\n  try {\n    const data = await api(`/api/videos/${videoId}/open`, { method: 'POST' });\n    state.activeVideo = data.video;\n    if (data.auto_marked_reviewed) {\n      showToast('Opened video \u2014 automatically marked as Reviewed');\n    }\n    await refreshDashboard();\n    render();\n  } catch (err) {\n    showToast(err.message);\n  }\n}\n\nasync function openExternalDriveAndMark(videoId, driveUrl, event) {\n  if (event) event.stopPropagation();\n  window.open(driveUrl, '_blank', 'noopener,noreferrer');\n  if (state.user && state.user.role === 'owner') {\n    try {\n      const data = await api(`/api/videos/${videoId}/open`, { method: 'POST' });\n      if (data.auto_marked_reviewed) {\n        showToast('Drive link opened \u2014 marked as Reviewed');\n      }\n      if (state.activeVideo && state.activeVideo.id === videoId) {\n        state.activeVideo = data.video;\n      }\n      await refreshDashboard();\n      render();\n    } catch (err) {\n      showToast(err.message);\n    }\n  }\n}\n\nasync function toggleVideoField(videoId, field, value) {\n  try {\n    const data = await api(`/api/videos/${videoId}`, {\n      method: 'PATCH',\n      body: JSON.stringify({ [field]: value }),\n    });\n    if (state.activeVideo && state.activeVideo.id === videoId) {\n      state.activeVideo = data.video;\n    }\n    await refreshDashboard();\n    render();\n    if (field === 'is_reviewed') {\n      showToast(value ? 'Marked as Reviewed' : 'Marked as Unreviewed');\n    } else if (field === 'is_paid') {\n      showToast(value ? 'Marked as Paid' : 'Marked as Unpaid');\n    }\n  } catch (err) {\n    showToast(err.message);\n    render();\n  }\n}\n\nasync function saveAmount(videoId, rawAmount) {\n  try {\n    const amount = rawAmount.trim() === '' ? null : Number(rawAmount);\n    const data = await api(`/api/videos/${videoId}`, {\n      method: 'PATCH',\n      body: JSON.stringify({ amount }),\n    });\n    if (state.activeVideo && state.activeVideo.id === videoId) {\n      state.activeVideo = data.video;\n    }\n    await refreshDashboard();\n    render();\n    showToast('Payout amount updated');\n  } catch (err) {\n    showToast(err.message);\n  }\n}\n\nasync function deleteVideo(videoId) {\n  if (!confirm('Delete this video entry? This cannot be undone.')) return;\n  try {\n    await api(`/api/videos/${videoId}`, { method: 'DELETE' });\n    state.activeVideo = null;\n    await refreshDashboard();\n    render();\n    showToast('Video removed');\n  } catch (err) {\n    showToast(err.message);\n  }\n}\n\nfunction renderAuth() {\n  const isOwner = state.authMode === 'owner';\n  return `\n    <div class=\"auth-shell\">\n      <div class=\"auth-stage\">\n        <section class=\"hero-side\">\n          <div class=\"hero-eyebrow pop-text\">Neon Dusk Studio \u00b7 CutCheck</div>\n          <h1 class=\"hero-title pop-text\" style=\"animation-delay: 0.08s;\">\n            REVIEW CUTS.<br/>\n            <span class=\"neon-accent\">TRACK PAYOUTS.</span><br/>\n            CHAT LIVE.\n          </h1>\n          <p class=\"hero-lead pop-text\" style=\"animation-delay: 0.16s;\">\n            Your personal command center for editor Google Drive submissions, instant review tracking, payment checklists, and real-time clan messaging.\n          </p>\n          <div class=\"hero-highlights pop-text\" style=\"animation-delay: 0.24s;\">\n            <div class=\"hero-pill-card glass-panel glow-item\">\n              <div class=\"hero-pill-num\">01</div>\n              <div class=\"hero-pill-title\">Auto-Reviewed on Open</div>\n            </div>\n            <div class=\"hero-pill-card glass-panel glow-item\">\n              <div class=\"hero-pill-num\">02</div>\n              <div class=\"hero-pill-title\">Paid &amp; Unpaid Ledger</div>\n            </div>\n            <div class=\"hero-pill-card glass-panel glow-item\">\n              <div class=\"hero-pill-num\">03</div>\n              <div class=\"hero-pill-title\">Real-Time Email Chat</div>\n            </div>\n          </div>\n        </section>\n\n        <div class=\"auth-card glass-panel glow-item pop-text\" style=\"animation-delay: 0.12s;\">\n          <div class=\"brand-row\">\n            <div class=\"brand-mark\">CC</div>\n            <div class=\"brand-name\">CutCheck</div>\n          </div>\n          <h2 class=\"auth-card-title\">${isOwner ? 'Owner Sign In' : 'Editor Sign In'}</h2>\n          <p class=\"auth-subtitle\" style=\"margin-top:0;\">\n            ${\n              isOwner\n                ? 'Open your review dashboard, mark payouts, and message editors.'\n                : 'Sign in with your email ID to send Drive links and read feedback.'\n            }\n          </p>\n\n          <div class=\"role-tabs\">\n            <button type=\"button\" class=\"role-tab ${isOwner ? 'active' : ''}\" data-auth-mode=\"owner\">\n              Reviewer (Owner)\n            </button>\n            <button type=\"button\" class=\"role-tab ${!isOwner ? 'active' : ''}\" data-auth-mode=\"editor\">\n              Editor (Email ID)\n            </button>\n          </div>\n\n          ${state.authError ? `<div class=\"error-banner\">${esc(state.authError)}</div>` : ''}\n\n          <form id=\"auth-form\">\n            <div class=\"field\">\n              <label for=\"auth-email\">${isOwner ? 'Your Owner Email' : 'Editor Email ID'}</label>\n              <input\n                id=\"auth-email\"\n                class=\"input\"\n                type=\"email\"\n                required\n                placeholder=\"${isOwner ? 'you@yourdomain.com' : 'editor@gmail.com'}\"\n              />\n            </div>\n\n            <div class=\"field\">\n              <label for=\"auth-name\">${isOwner ? 'Display Name (optional)' : 'Your Name (optional)'}</label>\n              <input\n                id=\"auth-name\"\n                class=\"input\"\n                type=\"text\"\n                placeholder=\"${isOwner ? 'e.g. Studio Owner' : 'e.g. Alex Rivera'}\"\n              />\n            </div>\n\n            <button type=\"submit\" class=\"btn btn-primary btn-full\" style=\"margin-top:8px;\">\n              ${isOwner ? 'Enter Review Dashboard \u2192' : 'Sign In as Editor \u2192'}\n            </button>\n          </form>\n        </div>\n      </div>\n    </div>\n  `;\n}\n\nfunction renderTopbar() {\n  const u = state.user;\n  return `\n    <header class=\"topbar\">\n      <div class=\"topbar-inner\">\n        <div class=\"brand-row\">\n          <div class=\"brand-mark\">CC</div>\n          <div class=\"brand-name\">CutCheck</div>\n        </div>\n        <div class=\"user-cluster\">\n          <div class=\"user-pill\">\n            <div class=\"avatar\">${esc(initials(u.name))}</div>\n            <div class=\"user-meta\">\n              <strong>${esc(u.name)}</strong>\n              <span style=\"color: var(--ink-muted);\">${esc(u.email)}</span>\n              <span class=\"role-badge ${u.role}\">${u.role === 'owner' ? 'Owner' : 'Editor'}</span>\n            </div>\n          </div>\n          <button type=\"button\" id=\"logout-btn\" class=\"btn btn-secondary btn-sm\">Sign Out</button>\n        </div>\n      </div>\n    </header>\n  `;\n}\n\nfunction renderKpis() {\n  const s = state.stats;\n  const isOwner = state.user.role === 'owner';\n  const f = state.filter;\n  return `\n    <section class=\"section-block\" id=\"video-list-section\">\n      <div class=\"section-header\">\n        <h2 class=\"section-title\">01 \u2014 Overview Metrics (Click any card to view videos)</h2>\n      </div>\n      <div class=\"kpi-grid\">\n        <button type=\"button\" class=\"kpi-card glass-panel glow-item ${f === 'all' ? 'active-kpi' : ''}\" data-jump-filter=\"all\">\n          <div class=\"kpi-label\">Total Videos</div>\n          <div class=\"kpi-value\">\n            <span>${s.total}</span>\n            <span class=\"kpi-sub\">All</span>\n          </div>\n          <div class=\"kpi-cta\"><span>View all videos</span><span>\u2192</span></div>\n        </button>\n\n        <button type=\"button\" class=\"kpi-card glass-panel glow-item ${s.unreviewed > 0 ? 'warn' : 'good'} ${f === 'unreviewed' ? 'active-kpi' : ''}\" data-jump-filter=\"unreviewed\">\n          <div class=\"kpi-label\">Left to Review</div>\n          <div class=\"kpi-value\">\n            <span>${s.unreviewed}</span>\n            <span class=\"kpi-sub\">${s.unreviewed === 0 ? 'Clear' : 'Pending'}</span>\n          </div>\n          <div class=\"kpi-cta\"><span>Jump to unreviewed</span><span>\u2192</span></div>\n        </button>\n\n        <button type=\"button\" class=\"kpi-card glass-panel glow-item good ${f === 'reviewed' ? 'active-kpi' : ''}\" data-jump-filter=\"reviewed\">\n          <div class=\"kpi-label\">Reviewed</div>\n          <div class=\"kpi-value\">\n            <span>${s.reviewed}</span>\n            <span class=\"kpi-sub\">${s.total ? Math.round((s.reviewed / s.total) * 100) : 0}%</span>\n          </div>\n          <div class=\"kpi-cta\"><span>Jump to reviewed</span><span>\u2192</span></div>\n        </button>\n\n        <button type=\"button\" class=\"kpi-card glass-panel glow-item ${s.unpaid > 0 ? 'rose' : 'good'} ${f === 'unpaid' ? 'active-kpi' : ''}\" data-jump-filter=\"unpaid\">\n          <div class=\"kpi-label\">${isOwner ? 'Unpaid' : 'Awaiting Pay'}</div>\n          <div class=\"kpi-value\">\n            <span>${s.unpaid}</span>\n            <span class=\"kpi-sub\">${s.unpaid_amount > 0 ? formatMoney(s.unpaid_amount) : 'Due'}</span>\n          </div>\n          <div class=\"kpi-cta\"><span>Jump to unpaid</span><span>\u2192</span></div>\n        </button>\n\n        <button type=\"button\" class=\"kpi-card glass-panel glow-item good ${f === 'paid' ? 'active-kpi' : ''}\" data-jump-filter=\"paid\">\n          <div class=\"kpi-label\">Paid</div>\n          <div class=\"kpi-value\">\n            <span>${s.paid}</span>\n            <span class=\"kpi-sub\">${s.paid_amount > 0 ? formatMoney(s.paid_amount) : 'Settled'}</span>\n          </div>\n          <div class=\"kpi-cta\"><span>Jump to paid</span><span>\u2192</span></div>\n        </button>\n      </div>\n    </section>\n  `;\n}\n\nfunction renderEditorSubmitCard() {\n  return `\n    <section class=\"section-block\" id=\"video-list-section\">\n      <div class=\"section-header\">\n        <h2 class=\"section-title\">02 \u2014 Submit New Video</h2>\n      </div>\n      <div class=\"submit-card glass-panel glow-item\">\n        <form id=\"submit-video-form\">\n          <div class=\"form-grid-even\">\n            <div class=\"field\">\n              <label for=\"vid-title\">Video Title *</label>\n              <input id=\"vid-title\" class=\"input\" type=\"text\" required placeholder=\"e.g. Episode 15 \u2014 Final Cut\" />\n            </div>\n            <div class=\"field\">\n              <label for=\"vid-url\">Google Drive Link *</label>\n              <input id=\"vid-url\" class=\"input\" type=\"url\" required placeholder=\"https://drive.google.com/file/d/...\" />\n            </div>\n            <div class=\"field\">\n              <label for=\"vid-amount\">Fee / Amount ($ optional)</label>\n              <input id=\"vid-amount\" class=\"input\" type=\"number\" min=\"0\" step=\"0.01\" placeholder=\"150\" />\n            </div>\n            <div class=\"field\">\n              <label for=\"vid-notes\">Notes for Reviewer (optional)</label>\n              <input id=\"vid-notes\" class=\"input\" type=\"text\" placeholder=\"e.g. Color graded, check audio at 01:40\" />\n            </div>\n            <div class=\"field\">\n              <label for=\"vid-version\">Cut Version</label>\n              <input id=\"vid-version\" class=\"input\" type=\"number\" min=\"1\" step=\"1\" value=\"1\" />\n            </div>\n          </div>\n          <div style=\"display:flex;justify-content:flex-end;margin-top:4px;\">\n            <button type=\"submit\" class=\"btn btn-primary\" ${state.submittingVideo ? 'disabled' : ''}>\n              ${state.submittingVideo ? 'Submitting...' : 'Submit Video Link'}\n            </button>\n          </div>\n        </form>\n      </div>\n    </section>\n  `;\n}\n\nfunction renderPayoutSummary() {\n  if (!state.user || state.user.role !== 'owner') return '';\n  const unpaidEditors = state.editors.filter((ed) => Number(ed.unpaid_videos) > 0);\n  if (unpaidEditors.length === 0) return '';\n\n  return `\n    <section class=\"section-block\">\n      <div class=\"section-header\">\n        <h2 class=\"section-title\">Editor Payout Queue (1-Click Settle)</h2>\n      </div>\n      <div class=\"payout-strip\">\n        ${unpaidEditors\n          .map(\n            (ed) => `\n          <div class=\"payout-card glass-panel glow-item\">\n            <div style=\"min-width:0;\">\n              <div style=\"font-weight:700;font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;\">${esc(ed.name)}</div>\n              <div style=\"font-size:12px;color:var(--ink-muted);\">\n                ${ed.unpaid_videos} unpaid ${ed.unpaid_amount > 0 ? `\u2022 <strong>${formatMoney(ed.unpaid_amount)}</strong>` : ''}\n              </div>\n            </div>\n            <button type=\"button\" class=\"btn btn-primary btn-sm\" data-settle-editor=\"${ed.id}\">\n              Settle All\n            </button>\n          </div>\n        `\n          )\n          .join('')}\n      </div>\n    </section>\n  `;\n}\n\nfunction renderToolbar() {\n  const isOwner = state.user.role === 'owner';\n  const sectionNum = isOwner ? '02' : '03';\n  const filters = isOwner\n    ? [\n        { id: 'all', label: 'All' },\n        { id: 'unreviewed', label: 'Left to Review' },\n        { id: 'reviewed', label: 'Reviewed' },\n        { id: 'unpaid', label: 'Unpaid' },\n        { id: 'paid', label: 'Paid' },\n        { id: 'reviewed_unpaid', label: 'Reviewed & Unpaid' },\n      ]\n    : [\n        { id: 'all', label: 'All' },\n        { id: 'unreviewed', label: 'Pending Review' },\n        { id: 'reviewed', label: 'Reviewed' },\n        { id: 'unpaid', label: 'Unpaid' },\n        { id: 'paid', label: 'Paid' },\n      ];\n\n  return `\n    <section class=\"section-block\" id=\"video-list-section\">\n      <div class=\"section-header\">\n        <h2 class=\"section-title\">${sectionNum} \u2014 Filter &amp; Sort Queue</h2>\n      </div>\n      <div class=\"toolbar glass-panel glow-item\">\n        <div class=\"filter-pills\">\n          ${filters\n            .map(\n              (f) => `\n            <button type=\"button\" class=\"filter-pill ${state.filter === f.id ? 'active' : ''}\" data-filter=\"${f.id}\">\n              ${esc(f.label)}\n            </button>\n          `\n            )\n            .join('')}\n        </div>\n\n        <div class=\"toolbar-controls\">\n          <input\n            id=\"search-input\"\n            class=\"input\"\n            type=\"search\"\n            placeholder=\"Search title, notes, email...\"\n            value=\"${esc(state.search)}\"\n          />\n\n          ${\n            isOwner\n              ? `\n            <select id=\"editor-filter\" class=\"select\" aria-label=\"Filter by editor\">\n              <option value=\"all\" ${state.editorId === 'all' ? 'selected' : ''}>All Editors</option>\n              ${state.editors\n                .map(\n                  (ed) => `\n                <option value=\"${ed.id}\" ${String(state.editorId) === String(ed.id) ? 'selected' : ''}>\n                  ${esc(ed.name)} (${ed.total_videos})\n                </option>\n              `\n                )\n                .join('')}\n            </select>\n          `\n              : ''\n          }\n\n          <select id=\"sort-select\" class=\"select\" aria-label=\"Sort videos\">\n            <option value=\"newest\" ${state.sort === 'newest' ? 'selected' : ''}>Sort: Newest First</option>\n            <option value=\"oldest\" ${state.sort === 'oldest' ? 'selected' : ''}>Sort: Oldest First</option>\n            <option value=\"unreviewed_first\" ${state.sort === 'unreviewed_first' ? 'selected' : ''}>Sort: Unreviewed First</option>\n            <option value=\"unpaid_first\" ${state.sort === 'unpaid_first' ? 'selected' : ''}>Sort: Unpaid First</option>\n            ${isOwner ? `<option value=\"editor\" ${state.sort === 'editor' ? 'selected' : ''}>Sort: By Editor</option>` : ''}\n          </select>\n\n          ${\n            isOwner\n              ? `\n            <button type=\"button\" id=\"pay-reviewed-btn\" class=\"btn btn-primary btn-sm\" title=\"Mark all reviewed unpaid videos as Paid\">\n              Pay All Reviewed\n            </button>\n            <a href=\"/api/videos/export.csv\" class=\"btn btn-secondary btn-sm\" title=\"Download CSV accounting ledger\">\n              Export CSV\n            </a>\n          `\n              : ''\n          }\n        </div>\n      </div>\n    </section>\n  `;\n}\n\nfunction renderVideoRow(v, index) {\n  const isOwner = state.user.role === 'owner';\n  const amountText = formatMoney(v.amount);\n  const numLabel = String(index + 1).padStart(2, '0');\n\n  return `\n    <article class=\"video-row glow-item\" data-video-id=\"${v.id}\">\n      <div class=\"row-index\">${numLabel}</div>\n\n      <div class=\"video-main\">\n        <div class=\"video-title-line\">\n          <span class=\"video-title\" data-open-video=\"${v.id}\">${esc(v.title)}</span>\n          <span class=\"badge badge-neutral\">v${v.version || 1}</span>\n          ${v.verdict === 'approved' ? `<span class=\"badge badge-reviewed\">\u2713 Approved</span>` : ''}\n          ${v.verdict === 'revision' ? `<span class=\"badge badge-pending\">\u21bb Revision</span>` : ''}\n          ${amountText ? `<span class=\"badge badge-neutral\">${esc(amountText)}</span>` : ''}\n          <span class=\"badge badge-neutral\" title=\"Comments\">\ud83d\udcac ${v.comment_count || 0}</span>\n        </div>\n\n        <div class=\"video-meta\">\n          <span class=\"editor-chip\">\n            <span class=\"avatar\" style=\"width:20px;height:20px;font-size:9px;\">${esc(initials(v.editor_name))}</span>\n            ${esc(v.editor_name)} <span style=\"color:var(--ink-muted);\">(${esc(v.editor_email)})</span>\n          </span>\n          <span>\u2022</span>\n          <span>Submitted ${esc(formatTime(v.created_at))}</span>\n        </div>\n\n        ${v.notes ? `<div class=\"video-notes\">${esc(v.notes)}</div>` : ''}\n        ${\n          v.latest_comment\n            ? `<div class=\"comment-preview\"><strong>Latest comment:</strong> ${esc(v.latest_comment)}</div>`\n            : ''\n        }\n      </div>\n\n      <div class=\"col-center\">\n        <button\n          type=\"button\"\n          class=\"btn btn-secondary btn-sm\"\n          title=\"Open Google Drive link in new tab\"\n          data-open-drive=\"${v.id}\"\n          data-drive-url=\"${esc(v.drive_url)}\"\n        >\n          Drive Link \u2197\n        </button>\n      </div>\n\n      ${\n        isOwner\n          ? `\n        <div class=\"col-center\">\n          <div class=\"check-control\">\n            <label class=\"check-label review-check\">\n              <input type=\"checkbox\" data-toggle-review=\"${v.id}\" ${v.is_reviewed ? 'checked' : ''} />\n              <span>Reviewed</span>\n            </label>\n            <span class=\"check-sub\">${v.is_reviewed ? formatTime(v.reviewed_at) : 'Pending'}</span>\n          </div>\n        </div>\n\n        <div class=\"col-center\">\n          <div class=\"check-control\">\n            <label class=\"check-label paid-check\">\n              <input type=\"checkbox\" data-toggle-paid=\"${v.id}\" ${v.is_paid ? 'checked' : ''} />\n              <span>Money Paid</span>\n            </label>\n            <span class=\"check-sub\">${v.is_paid ? formatTime(v.paid_at) : 'Unpaid'}</span>\n          </div>\n        </div>\n      `\n          : `\n        <div class=\"col-center\">\n          <span class=\"badge ${v.is_reviewed ? 'badge-reviewed' : 'badge-pending'}\">\n            ${v.is_reviewed ? '\u2713 Reviewed' : '\u23f3 Pending'}\n          </span>\n          <span class=\"check-sub\">${v.is_reviewed ? formatTime(v.reviewed_at) : 'Not yet opened'}</span>\n        </div>\n\n        <div class=\"col-center\">\n          <span class=\"badge ${v.is_paid ? 'badge-paid' : 'badge-unpaid'}\">\n            ${v.is_paid ? '\u2713 Paid' : 'Unpaid'}\n          </span>\n          <span class=\"check-sub\">${v.is_paid ? formatTime(v.paid_at) : 'Awaiting payout'}</span>\n        </div>\n      `\n      }\n\n      <div class=\"col-center\">\n        <div class=\"action-pair\">\n          <button type=\"button\" class=\"btn btn-primary btn-sm\" data-open-video=\"${v.id}\">\n            ${isOwner ? 'Review' : 'Comments'}\n          </button>\n          ${\n            isOwner\n              ? `<button type=\"button\" class=\"btn btn-secondary btn-sm\" title=\"Message ${esc(v.editor_name)}\" data-chat-peer=\"${v.editor_id}\">\ud83d\udcac</button>`\n              : ''\n          }\n        </div>\n      </div>\n    </article>\n  `;\n}\n\nfunction renderVideoList() {\n  const isOwner = state.user.role === 'owner';\n  const sectionNum = isOwner ? '03' : '04';\n\n  return `\n    <section class=\"section-block\" id=\"video-list-section\">\n      <div class=\"section-header\">\n        <h2 class=\"section-title\">${sectionNum} \u2014 Video List (${state.videos.length})</h2>\n      </div>\n      <div class=\"video-table-wrap glass-panel\">\n        ${\n          state.videos.length === 0\n            ? `\n          <div class=\"empty-state\">\n            <h3>No videos yet</h3>\n            <p style=\"margin:0;\">\n              ${\n                isOwner\n                  ? 'Ask your editors to sign in with their email ID and submit their Google Drive video links.'\n                  : 'Submit your first Google Drive video link above to get started.'\n              }\n            </p>\n          </div>\n        `\n            : `\n          <div class=\"video-table-header\">\n            <div>#</div>\n            <div>Video &amp; Editor</div>\n            <div>Drive File</div>\n            <div>Review Status</div>\n            <div>Payment Status</div>\n            <div>Action</div>\n          </div>\n          <div class=\"video-list\">\n            ${state.videos.map((v, idx) => renderVideoRow(v, idx)).join('')}\n          </div>\n        `\n        }\n      </div>\n    </section>\n  `;\n}\n\nfunction renderDrawer() {\n  const v = state.activeVideo;\n  if (!v) return '';\n  const isOwner = state.user.role === 'owner';\n  const previewUrl = extractDrivePreviewUrl(v.drive_url);\n\n  return `\n    <div class=\"drawer-backdrop\" id=\"drawer-backdrop\">\n      <aside class=\"drawer\" role=\"dialog\" aria-modal=\"true\" aria-label=\"Video Review Details\">\n        <div class=\"drawer-header\">\n          <div>\n            <h3 class=\"drawer-title\">${esc(v.title)} <span class=\"badge badge-neutral\" style=\"vertical-align:middle;\">v${v.version || 1}</span></h3>\n            <div class=\"video-meta\" style=\"margin-top:4px;\">\n              <span>By <strong>${esc(v.editor_name)}</strong> (${esc(v.editor_email)})</span>\n              <span>\u2022</span>\n              <span>${esc(formatTime(v.created_at))}</span>\n            </div>\n          </div>\n          <div style=\"display:flex;align-items:center;gap:8px;\">\n            ${\n              isOwner\n                ? `<button type=\"button\" id=\"next-unreviewed-btn\" class=\"btn btn-secondary btn-sm\" title=\"Shortcut: N\">Next Unreviewed \u2192</button>`\n                : ''\n            }\n            <button type=\"button\" id=\"close-drawer-btn\" class=\"btn btn-ghost btn-sm\" aria-label=\"Close\">\u2715</button>\n          </div>\n        </div>\n\n        <div class=\"drawer-body\">\n          <div class=\"video-preview-box\">\n            ${\n              previewUrl\n                ? `<iframe class=\"video-iframe\" src=\"${esc(previewUrl)}\" allow=\"autoplay; fullscreen\"></iframe>`\n                : `<div style=\"padding: 28px 20px; text-align:center; color:var(--ink-muted); font-size:13px;\">\n                    Embedded preview is available for standard Google Drive file links. Click below to open the link directly.\n                   </div>`\n            }\n            <div class=\"drive-bar\">\n              <span class=\"drive-url-text\" title=\"${esc(v.drive_url)}\">${esc(v.drive_url)}</span>\n              <a href=\"${esc(v.drive_url)}\" target=\"_blank\" rel=\"noopener noreferrer\" class=\"btn btn-secondary btn-sm\">\n                Open in Google Drive \u2197\n              </a>\n            </div>\n          </div>\n\n          ${\n            v.notes\n              ? `<div>\n                  <div style=\"font-size:11.5px;font-weight:700;color:var(--ink-muted);margin-bottom:5px;letter-spacing:0.05em;\">EDITOR NOTES</div>\n                  <div style=\"font-size:13.5px;color:var(--ink-secondary);background:rgba(41,0,0,0.5);padding:11px 13px;border-radius:10px;border:1px solid var(--border);\">${esc(v.notes)}</div>\n                </div>`\n              : ''\n          }\n\n          ${\n            isOwner\n              ? `\n            <div class=\"drawer-controls\">\n              <div class=\"check-control\">\n                <label class=\"check-label review-check\">\n                  <input type=\"checkbox\" data-toggle-review=\"${v.id}\" ${v.is_reviewed ? 'checked' : ''} />\n                  <span>Reviewed</span>\n                </label>\n                <span class=\"check-sub\">${v.is_reviewed ? formatTime(v.reviewed_at) : 'Pending'}</span>\n              </div>\n\n              <div class=\"check-control\">\n                <label class=\"check-label paid-check\">\n                  <input type=\"checkbox\" data-toggle-paid=\"${v.id}\" ${v.is_paid ? 'checked' : ''} />\n                  <span>Money Paid</span>\n                </label>\n                <span class=\"check-sub\">${v.is_paid ? formatTime(v.paid_at) : 'Unpaid'}</span>\n              </div>\n\n              <div style=\"display:flex;gap:6px;align-items:center;\">\n                <input\n                  id=\"drawer-amount-input\"\n                  class=\"input\"\n                  type=\"number\"\n                  min=\"0\"\n                  step=\"0.01\"\n                  placeholder=\"Amount $\"\n                  value=\"${v.amount !== null && v.amount !== undefined ? esc(v.amount) : ''}\"\n                  style=\"padding:7px 9px;font-size:13px;\"\n                />\n                <button type=\"button\" id=\"save-amount-btn\" class=\"btn btn-secondary btn-sm\">Save</button>\n              </div>\n            </div>\n\n            <div style=\"display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;\">\n              <div class=\"verdict-group\">\n                <button type=\"button\" class=\"verdict-pill ${v.verdict === 'pending' ? 'active-pending' : ''}\" data-set-verdict=\"pending\">Pending</button>\n                <button type=\"button\" class=\"verdict-pill ${v.verdict === 'approved' ? 'active-approved' : ''}\" data-set-verdict=\"approved\">\u2713 Approved</button>\n                <button type=\"button\" class=\"verdict-pill ${v.verdict === 'revision' ? 'active-revision' : ''}\" data-set-verdict=\"revision\">\u21bb Needs Revision</button>\n              </div>\n              <div style=\"font-size:11px;color:var(--ink-muted);\">\n                Shortcuts: <span class=\"kbd\">N</span> Next \u2022 <span class=\"kbd\">R</span> Reviewed \u2022 <span class=\"kbd\">P</span> Paid \u2022 <span class=\"kbd\">Esc</span> Close\n              </div>\n            </div>\n          `\n              : `\n            <div style=\"display:flex;gap:8px;flex-wrap:wrap;\">\n              <span class=\"badge ${v.is_reviewed ? 'badge-reviewed' : 'badge-pending'}\">\n                ${v.is_reviewed ? `\u2713 Reviewed (${formatTime(v.reviewed_at)})` : '\u23f3 Pending Review'}\n              </span>\n              <span class=\"badge ${v.is_paid ? 'badge-paid' : 'badge-unpaid'}\">\n                ${v.is_paid ? `\u2713 Money Paid (${formatTime(v.paid_at)})` : 'Unpaid'}\n              </span>\n              ${v.amount !== null ? `<span class=\"badge badge-neutral\">Fee: ${esc(formatMoney(v.amount))}</span>` : ''}\n            </div>\n          `\n          }\n\n          <section class=\"comments-section\">\n            <h4>Comments &amp; Feedback (${v.comments ? v.comments.length : 0})</h4>\n            <div class=\"comment-list\">\n              ${\n                v.comments && v.comments.length\n                  ? v.comments\n                      .map(\n                        (c) => `\n                  <div class=\"comment-item ${c.author_role === 'owner' ? 'owner' : ''}\">\n                    <div class=\"comment-head\">\n                      <span class=\"comment-author\">\n                        ${esc(c.author_name)}\n                        <span class=\"role-badge ${c.author_role}\">${c.author_role === 'owner' ? 'Owner' : 'Editor'}</span>\n                      </span>\n                      <span class=\"comment-time\">${esc(formatTime(c.created_at))}</span>\n                    </div>\n                    <div class=\"comment-body\">${esc(c.body)}</div>\n                  </div>\n                `\n                      )\n                      .join('')\n                  : `<div style=\"font-size:13px;color:var(--ink-muted);padding:8px 0;\">No comments yet. Leave feedback below.</div>`\n              }\n            </div>\n\n            <form id=\"comment-form\" class=\"comment-form\">\n              ${\n                isOwner\n                  ? `<div class=\"quick-chips\">\n                      <button type=\"button\" class=\"quick-chip\" data-quick-comment=\"\ud83d\udc4d Great cut, approved!\">\ud83d\udc4d Great cut</button>\n                      <button type=\"button\" class=\"quick-chip\" data-quick-comment=\"\ud83d\udd0a Lower BGM slightly so dialogue is clearer.\">\ud83d\udd0a Lower BGM</button>\n                      <button type=\"button\" class=\"quick-chip\" data-quick-comment=\"\u2702\ufe0f Tighten the intro hook by a few frames.\">\u2702\ufe0f Tighten intro</button>\n                      <button type=\"button\" class=\"quick-chip\" data-quick-comment=\"\ud83c\udfa8 Check color grading / exposure consistency.\">\ud83c\udfa8 Color check</button>\n                     </div>`\n                  : ''\n              }\n              <textarea\n                id=\"comment-input\"\n                class=\"textarea\"\n                required\n                placeholder=\"${\n                  isOwner\n                    ? 'Write review notes or timestamped feedback for the editor...'\n                    : 'Reply to reviewer...'\n                }\"\n              ></textarea>\n              <div style=\"display:flex;justify-content:space-between;align-items:center;gap:8px;\">\n                ${\n                  isOwner || !v.is_paid\n                    ? `<button type=\"button\" id=\"delete-video-btn\" class=\"btn btn-danger btn-sm\">Delete Video</button>`\n                    : `<span></span>`\n                }\n                <button type=\"submit\" class=\"btn btn-primary btn-sm\" ${state.postingComment ? 'disabled' : ''}>\n                  ${state.postingComment ? 'Posting...' : 'Post Comment'}\n                </button>\n              </div>\n            </form>\n          </section>\n        </div>\n      </aside>\n    </div>\n  `;\n}\n\nfunction renderFloatingChat() {\n  const u = state.user;\n  const peerVideos = state.chatPeer\n    ? state.videos.filter((v) =>\n        u.role === 'owner' ? v.editor_id === state.chatPeer.id : v.editor_id === u.id\n      )\n    : state.videos;\n\n  const fab = `\n    <button\n      type=\"button\"\n      id=\"chat-fab-btn\"\n      class=\"chat-fab glow-item\"\n      aria-label=\"${state.chatOpen ? 'Close chat' : 'Open editor chat'}\"\n      title=\"${u.role === 'owner' ? 'Chat with Editors' : 'Chat with Owner'}\"\n    >\n      <span>${state.chatOpen ? '\u2715' : '\ud83d\udcac'}</span>\n      ${!state.chatOpen && state.chatUnreadTotal > 0 ? `<span class=\"chat-fab-badge\">${state.chatUnreadTotal}</span>` : ''}\n    </button>\n  `;\n\n  if (!state.chatOpen) return fab;\n\n  return `\n    ${fab}\n    <aside class=\"chat-popover\" role=\"dialog\" aria-modal=\"false\" aria-label=\"Direct Real-Time Chat\">\n      <div class=\"drawer-header\">\n        <div>\n          <h3 class=\"drawer-title\">Live Direct Chat</h3>\n          <div class=\"video-meta\" style=\"margin-top:2px;\">\n            <span>${u.role === 'owner' ? 'Message any editor &amp; tag a video to discuss' : 'Message the owner &amp; tag a video'}</span>\n          </div>\n        </div>\n        <button type=\"button\" id=\"close-chat-btn\" class=\"btn btn-ghost btn-sm\" aria-label=\"Close\">\u2715</button>\n      </div>\n\n      <div class=\"chat-layout\">\n        <div class=\"chat-threads\">\n          <form id=\"chat-new-email-form\" style=\"display:flex;gap:5px;margin-bottom:8px;\">\n            <input\n              id=\"chat-new-email-input\"\n              class=\"input\"\n              type=\"email\"\n              required\n              placeholder=\"Message email ID...\"\n              style=\"padding:7px 9px;font-size:12px;\"\n            />\n            <button type=\"submit\" class=\"btn btn-primary btn-sm\" title=\"Start chat with this email\">+</button>\n          </form>\n          ${\n            state.chatThreads.length === 0\n              ? `<div style=\"padding:10px 6px;font-size:12px;color:var(--ink-muted);\">\n                  Enter any email ID above to start a direct chat.\n                 </div>`\n              : state.chatThreads\n                  .map(\n                    (t) => `\n              <button\n                type=\"button\"\n                class=\"chat-thread-btn ${state.chatPeer && state.chatPeer.id === t.id ? 'active' : ''}\"\n                data-select-peer=\"${t.id}\"\n              >\n                <div style=\"min-width:0;\">\n                  <div style=\"font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;\">\n                    ${esc(t.name)}\n                  </div>\n                  <div style=\"font-size:11px;color:var(--ink-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;\">\n                    ${esc(t.last_message || t.email)}\n                  </div>\n                </div>\n                ${t.unread_count > 0 ? `<span class=\"unread-dot\">${t.unread_count}</span>` : ''}\n              </button>\n            `\n                  )\n                  .join('')\n          }\n        </div>\n\n        <div class=\"chat-main\">\n          ${\n            !state.chatPeer\n              ? `<div class=\"empty-state\" style=\"margin:auto;\">\n                  <h3>Select a conversation</h3>\n                  <p style=\"margin:0;\">Choose an editor or owner on the left to start chatting.</p>\n                 </div>`\n              : `\n            <div style=\"padding:10px 16px;border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px;\">\n              <div class=\"avatar\">${esc(initials(state.chatPeer.name))}</div>\n              <div>\n                <div style=\"font-weight:700;font-size:13.5px;\">${esc(state.chatPeer.name)}</div>\n                <div style=\"font-size:11.5px;color:var(--ink-muted);\">${esc(state.chatPeer.email)}</div>\n              </div>\n            </div>\n\n            <div class=\"chat-messages\" id=\"chat-messages-box\">\n              ${\n                state.chatMessages.length === 0\n                  ? `<div style=\"margin:auto;text-align:center;color:var(--ink-muted);font-size:13px;\">\n                      No messages yet. Say hello or tag a video below!\n                     </div>`\n                  : state.chatMessages\n                      .map((m) => {\n                        const mine = m.sender_id === u.id;\n                        return `\n                          <div class=\"chat-bubble ${mine ? 'mine' : 'theirs'}\">\n                            ${\n                              m.video_id && m.video_title\n                                ? `<div>\n                                    <button type=\"button\" class=\"video-mention-chip\" data-open-video=\"${m.video_id}\">\n                                      <span>\ud83c\udfac</span>\n                                      <span>${esc(m.video_title)}</span>\n                                      <span>\u2197</span>\n                                    </button>\n                                   </div>`\n                                : ''\n                            }\n                            <div>${esc(m.body)}</div>\n                            <div class=\"chat-bubble-meta\">${mine ? 'You' : esc(m.sender_name)} \u2022 ${esc(formatTime(m.created_at))}</div>\n                          </div>\n                        `;\n                      })\n                      .join('')\n              }\n            </div>\n\n            <form id=\"chat-compose-form\" class=\"chat-compose-wrap\">\n              <div class=\"chat-video-picker\">\n                <span style=\"font-size:11.5px;font-weight:700;color:var(--ink-muted);white-space:nowrap;\">\ud83c\udfac Mention Video:</span>\n                <select id=\"chat-video-select\" class=\"select\" aria-label=\"Mention video\">\n                  <option value=\"\">None (general message)</option>\n                  ${peerVideos\n                    .map(\n                      (pv) => `\n                    <option value=\"${pv.id}\" ${String(state.chatVideoId) === String(pv.id) ? 'selected' : ''}>\n                      ${esc(pv.title)}\n                    </option>\n                  `\n                    )\n                    .join('')}\n                </select>\n              </div>\n              <div class=\"chat-compose\">\n                <input\n                  id=\"chat-message-input\"\n                  class=\"input\"\n                  type=\"text\"\n                  required\n                  autocomplete=\"off\"\n                  placeholder=\"Type a message to ${esc(state.chatPeer.name)}...\"\n                />\n                <button type=\"submit\" class=\"btn btn-primary\" ${state.sendingMessage ? 'disabled' : ''}>\n                  Send\n                </button>\n              </div>\n            </form>\n          `\n          }\n        </div>\n      </div>\n    </aside>\n  `;\n}\n\nfunction renderDashboard() {\n  const isOwner = state.user.role === 'owner';\n  return `\n    ${renderTopbar()}\n    <main class=\"container\">\n      <div class=\"page-header glass-panel glow-item\">\n        <div>\n          <h1 class=\"page-title pop-text\">${isOwner ? 'Video Review &amp; Payouts' : 'Editor Submission Portal'}</h1>\n          <p class=\"page-subtitle pop-text\" style=\"animation-delay:0.08s;\">\n            ${\n              isOwner\n                ? 'Opening any video automatically marks it as Reviewed. Manage comments, payouts, and live editor chat.'\n                : 'Submit Google Drive video links and track review status, reviewer comments, and payments.'\n            }\n          </p>\n        </div>\n      </div>\n\n      ${renderKpis()}\n      ${renderPayoutSummary()}\n      ${!isOwner ? renderEditorSubmitCard() : ''}\n      ${renderToolbar()}\n      ${renderVideoList()}\n    </main>\n    ${renderDrawer()}\n    ${renderFloatingChat()}\n  `;\n}\n\nfunction render() {\n  if (state.loading) {\n    appEl.innerHTML = `<div class=\"auth-shell\"><div style=\"color:var(--ink-muted);font-weight:700;\">Loading CutCheck...</div></div>`;\n    return;\n  }\n\n  if (!state.user) {\n    appEl.innerHTML = renderAuth();\n    bindAuthEvents();\n    return;\n  }\n\n  appEl.innerHTML = renderDashboard();\n  bindDashboardEvents();\n}\n\nfunction bindAuthEvents() {\n  document.querySelectorAll('[data-auth-mode]').forEach((btn) => {\n    btn.addEventListener('click', () => {\n      state.authMode = btn.dataset.authMode;\n      state.authError = '';\n      render();\n    });\n  });\n\n  const form = document.getElementById('auth-form');\n  if (form) {\n    form.addEventListener('submit', async (e) => {\n      e.preventDefault();\n      const email = document.getElementById('auth-email').value.trim();\n      const nameEl = document.getElementById('auth-name');\n      const name = nameEl ? nameEl.value.trim() : '';\n      try {\n        const data = await api('/api/auth/login', {\n          method: 'POST',\n          body: JSON.stringify({ mode: state.authMode, email, name }),\n        });\n        state.user = data.user;\n        state.authError = '';\n        state.filter = 'all';\n        state.editorId = 'all';\n        state.search = '';\n        await Promise.all([refreshDashboard(), refreshChatThreads()]);\n        connectChatStream();\n        render();\n      } catch (err) {\n        state.authError = err.message;\n        render();\n      }\n    });\n  }\n}\n\nfunction bindDashboardEvents() {\n  const logoutBtn = document.getElementById('logout-btn');\n  if (logoutBtn) {\n    logoutBtn.addEventListener('click', async () => {\n      disconnectChatStream();\n      await api('/api/auth/logout', { method: 'POST' });\n      state.user = null;\n      state.activeVideo = null;\n      state.chatOpen = false;\n      state.videos = [];\n      render();\n    });\n  }\n\n  const openChatBtn = document.getElementById('open-chat-btn');\n  if (openChatBtn) {\n    openChatBtn.addEventListener('click', () => openChatDrawer());\n  }\n\n  document.querySelectorAll('[data-chat-peer]').forEach((btn) => {\n    btn.addEventListener('click', () => openChatDrawer(Number(btn.dataset.chatPeer)));\n  });\n\n  const submitForm = document.getElementById('submit-video-form');\n  if (submitForm) {\n    submitForm.addEventListener('submit', async (e) => {\n      e.preventDefault();\n      const title = document.getElementById('vid-title').value.trim();\n      const drive_url = document.getElementById('vid-url').value.trim();\n      const amount = document.getElementById('vid-amount').value;\n      const notes = document.getElementById('vid-notes').value.trim();\n      const versionEl = document.getElementById('vid-version');\n      const version = versionEl ? Number(versionEl.value || 1) : 1;\n      state.submittingVideo = true;\n      render();\n      try {\n        await api('/api/videos', {\n          method: 'POST',\n          body: JSON.stringify({ title, drive_url, amount, notes, version }),\n        });\n        showToast('Video link submitted for review!');\n        await refreshDashboard();\n      } catch (err) {\n        showToast(err.message);\n      } finally {\n        state.submittingVideo = false;\n        render();\n      }\n    });\n  }\n\n  document.querySelectorAll('[data-filter]').forEach((btn) => {\n    btn.addEventListener('click', async () => {\n      state.filter = btn.dataset.filter;\n      await refreshDashboard();\n      render();\n    });\n  });\n\n  document.querySelectorAll('[data-jump-filter]').forEach((card) => {\n    card.addEventListener('click', async () => {\n      state.filter = card.dataset.jumpFilter;\n      await refreshDashboard();\n      render();\n      const target = document.getElementById('video-list-section');\n      if (target) {\n        target.scrollIntoView({ behavior: 'smooth', block: 'start' });\n      }\n    });\n  });\n\n  const sortSel = document.getElementById('sort-select');\n  if (sortSel) {\n    sortSel.addEventListener('change', async () => {\n      state.sort = sortSel.value;\n      await refreshDashboard();\n      render();\n    });\n  }\n\n  const editorSel = document.getElementById('editor-filter');\n  if (editorSel) {\n    editorSel.addEventListener('change', async () => {\n      state.editorId = editorSel.value;\n      await refreshDashboard();\n      render();\n    });\n  }\n\n  const searchInput = document.getElementById('search-input');\n  if (searchInput) {\n    let timer;\n    searchInput.addEventListener('input', () => {\n      clearTimeout(timer);\n      state.search = searchInput.value;\n      timer = setTimeout(async () => {\n        await refreshDashboard();\n        render();\n        const el = document.getElementById('search-input');\n        if (el) {\n          el.focus();\n          el.setSelectionRange(el.value.length, el.value.length);\n        }\n      }, 220);\n    });\n  }\n\n  document.querySelectorAll('[data-open-video]').forEach((el) => {\n    el.addEventListener('click', () => openVideoDrawer(Number(el.dataset.openVideo)));\n  });\n\n  document.querySelectorAll('[data-open-drive]').forEach((el) => {\n    el.addEventListener('click', (e) =>\n      openExternalDriveAndMark(Number(el.dataset.openDrive), el.dataset.driveUrl, e)\n    );\n  });\n\n  document.querySelectorAll('[data-toggle-review]').forEach((cb) => {\n    cb.addEventListener('change', () =>\n      toggleVideoField(Number(cb.dataset.toggleReview), 'is_reviewed', cb.checked)\n    );\n  });\n\n  document.querySelectorAll('[data-toggle-paid]').forEach((cb) => {\n    cb.addEventListener('change', () =>\n      toggleVideoField(Number(cb.dataset.togglePaid), 'is_paid', cb.checked)\n    );\n  });\n\n  const backdrop = document.getElementById('drawer-backdrop');\n  if (backdrop) {\n    backdrop.addEventListener('click', (e) => {\n      if (e.target === backdrop) {\n        state.activeVideo = null;\n        render();\n      }\n    });\n  }\n\n  const closeBtn = document.getElementById('close-drawer-btn');\n  if (closeBtn) {\n    closeBtn.addEventListener('click', () => {\n      state.activeVideo = null;\n      render();\n    });\n  }\n\n  const nextUnrevBtn = document.getElementById('next-unreviewed-btn');\n  if (nextUnrevBtn) {\n    nextUnrevBtn.addEventListener('click', () => {\n      const next = state.videos.find((v) => !v.is_reviewed && (!state.activeVideo || v.id !== state.activeVideo.id));\n      if (!next) {\n        showToast('All videos in this list are already reviewed!');\n        return;\n      }\n      openVideoDrawer(next.id);\n    });\n  }\n\n  document.querySelectorAll('[data-set-verdict]').forEach((btn) => {\n    btn.addEventListener('click', async () => {\n      if (!state.activeVideo) return;\n      try {\n        const data = await api(`/api/videos/${state.activeVideo.id}`, {\n          method: 'PATCH',\n          body: JSON.stringify({ verdict: btn.dataset.setVerdict }),\n        });\n        state.activeVideo = data.video;\n        await refreshDashboard();\n        render();\n        showToast(`Verdict set to ${btn.dataset.setVerdict}`);\n      } catch (err) {\n        showToast(err.message);\n      }\n    });\n  });\n\n  document.querySelectorAll('[data-quick-comment]').forEach((btn) => {\n    btn.addEventListener('click', () => {\n      const input = document.getElementById('comment-input');\n      if (!input) return;\n      const text = btn.dataset.quickComment;\n      input.value = input.value.trim() ? `${input.value.trim()}\\n${text}` : text;\n      input.focus();\n    });\n  });\n\n  document.querySelectorAll('[data-settle-editor]').forEach((btn) => {\n    btn.addEventListener('click', async () => {\n      try {\n        const data = await api('/api/videos/bulk-pay', {\n          method: 'POST',\n          body: JSON.stringify({ editorId: Number(btn.dataset.settleEditor) }),\n        });\n        await refreshDashboard();\n        render();\n        showToast(`Settled ${data.updated} unpaid video(s)`);\n      } catch (err) {\n        showToast(err.message);\n      }\n    });\n  });\n\n  const payReviewedBtn = document.getElementById('pay-reviewed-btn');\n  if (payReviewedBtn) {\n    payReviewedBtn.addEventListener('click', async () => {\n      try {\n        const data = await api('/api/videos/bulk-pay', {\n          method: 'POST',\n          body: JSON.stringify({ allReviewedUnpaid: true }),\n        });\n        await refreshDashboard();\n        render();\n        showToast(data.updated ? `Marked ${data.updated} reviewed video(s) as Paid` : 'No reviewed unpaid videos');\n      } catch (err) {\n        showToast(err.message);\n      }\n    });\n  }\n\n  const saveAmtBtn = document.getElementById('save-amount-btn');\n  if (saveAmtBtn && state.activeVideo) {\n    saveAmtBtn.addEventListener('click', () => {\n      const val = document.getElementById('drawer-amount-input').value;\n      saveAmount(state.activeVideo.id, val);\n    });\n  }\n\n  const delBtn = document.getElementById('delete-video-btn');\n  if (delBtn && state.activeVideo) {\n    delBtn.addEventListener('click', () => deleteVideo(state.activeVideo.id));\n  }\n\n  const commentForm = document.getElementById('comment-form');\n  if (commentForm && state.activeVideo) {\n    commentForm.addEventListener('submit', async (e) => {\n      e.preventDefault();\n      const input = document.getElementById('comment-input');\n      const body = input.value.trim();\n      if (!body) return;\n      state.postingComment = true;\n      render();\n      try {\n        const data = await api(`/api/videos/${state.activeVideo.id}/comments`, {\n          method: 'POST',\n          body: JSON.stringify({ body }),\n        });\n        state.activeVideo = data.video;\n        await refreshDashboard();\n        showToast('Comment posted');\n      } catch (err) {\n        showToast(err.message);\n      } finally {\n        state.postingComment = false;\n        render();\n      }\n    });\n  }\n\n  // Floating Chat FAB & Pop-out bindings\n  const chatFabBtn = document.getElementById('chat-fab-btn');\n  if (chatFabBtn) {\n    chatFabBtn.addEventListener('click', () => {\n      if (state.chatOpen) {\n        state.chatOpen = false;\n        render();\n      } else {\n        openChatDrawer();\n      }\n    });\n  }\n\n  const closeChatBtn = document.getElementById('close-chat-btn');\n  if (closeChatBtn) {\n    closeChatBtn.addEventListener('click', () => {\n      state.chatOpen = false;\n      render();\n    });\n  }\n\n  document.querySelectorAll('[data-select-peer]').forEach((btn) => {\n    btn.addEventListener('click', () => {\n      state.chatVideoId = '';\n      selectChatPeer(Number(btn.dataset.selectPeer));\n    });\n  });\n\n  const newEmailForm = document.getElementById('chat-new-email-form');\n  if (newEmailForm) {\n    newEmailForm.addEventListener('submit', async (e) => {\n      e.preventDefault();\n      const input = document.getElementById('chat-new-email-input');\n      const email = input.value.trim();\n      if (!email) return;\n      try {\n        const data = await api('/api/chat/start', {\n          method: 'POST',\n          body: JSON.stringify({ email }),\n        });\n        state.chatVideoId = '';\n        await selectChatPeer(data.peer.id);\n      } catch (err) {\n        showToast(err.message);\n      }\n    });\n  }\n\n  const chatVideoSelect = document.getElementById('chat-video-select');\n  if (chatVideoSelect) {\n    chatVideoSelect.addEventListener('change', () => {\n      state.chatVideoId = chatVideoSelect.value;\n    });\n  }\n\n  const chatComposeForm = document.getElementById('chat-compose-form');\n  if (chatComposeForm && state.chatPeer) {\n    chatComposeForm.addEventListener('submit', async (e) => {\n      e.preventDefault();\n      const input = document.getElementById('chat-message-input');\n      const body = input.value.trim();\n      if (!body) return;\n      state.sendingMessage = true;\n      try {\n        const videoId = state.chatVideoId ? Number(state.chatVideoId) : null;\n        const data = await api('/api/chat/messages', {\n          method: 'POST',\n          body: JSON.stringify({ recipientId: state.chatPeer.id, body, videoId }),\n        });\n        if (!state.chatMessages.some((m) => m.id === data.message.id)) {\n          state.chatMessages.push(data.message);\n        }\n        state.chatVideoId = '';\n        await refreshChatThreads();\n      } catch (err) {\n        showToast(err.message);\n      } finally {\n        state.sendingMessage = false;\n        render();\n        scrollChatToBottom();\n        const nextInput = document.getElementById('chat-message-input');\n        if (nextInput) nextInput.focus();\n      }\n    });\n  }\n}\n\n// Keyboard shortcuts for high-velocity review when drawer is open\ndocument.addEventListener('keydown', (e) => {\n  if (!state.activeVideo || !state.user) return;\n  const tag = (e.target && e.target.tagName) || '';\n  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;\n\n  if (e.key === 'Escape') {\n    state.activeVideo = null;\n    render();\n  } else if (state.user.role === 'owner' && e.key.toLowerCase() === 'n') {\n    const next = state.videos.find((v) => !v.is_reviewed && v.id !== state.activeVideo.id);\n    if (next) openVideoDrawer(next.id);\n    else showToast('All videos in this list are already reviewed!');\n  } else if (state.user.role === 'owner' && e.key.toLowerCase() === 'r') {\n    toggleVideoField(state.activeVideo.id, 'is_reviewed', !state.activeVideo.is_reviewed);\n  } else if (state.user.role === 'owner' && e.key.toLowerCase() === 'p') {\n    toggleVideoField(state.activeVideo.id, 'is_paid', !state.activeVideo.is_paid);\n  }\n});\n\nloadSession();\n", "/manifest.webmanifest": "{\n  \"name\": \"CutCheck \u2014 Video Review & Clan Chat\",\n  \"short_name\": \"CutCheck\",\n  \"description\": \"Review editor Drive videos, track payments, and chat in real time.\",\n  \"start_url\": \"/\",\n  \"display\": \"standalone\",\n  \"background_color\": \"#0d1b2a\",\n  \"theme_color\": \"#0d1b2a\",\n  \"icons\": [\n    {\n      \"src\": \"/icon.svg\",\n      \"sizes\": \"any\",\n      \"type\": \"image/svg+xml\",\n      \"purpose\": \"any maskable\"\n    }\n  ]\n}\n", "/icon.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 128 128\">\n  <defs>\n    <linearGradient id=\"g\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\">\n      <stop offset=\"0%\" stop-color=\"#415a77\"/>\n      <stop offset=\"100%\" stop-color=\"#0d1b2a\"/>\n    </linearGradient>\n  </defs>\n  <rect width=\"128\" height=\"128\" rx=\"28\" fill=\"url(#g)\"/>\n  <rect x=\"6\" y=\"6\" width=\"116\" height=\"116\" rx=\"24\" fill=\"none\" stroke=\"#e0e1dd\" stroke-opacity=\"0.35\" stroke-width=\"3\"/>\n  <text x=\"64\" y=\"79\" text-anchor=\"middle\" font-family=\"Arial, sans-serif\" font-weight=\"800\" font-size=\"52\" fill=\"#e0e1dd\">CC</text>\n</svg>\n"};
// --- EMBEDDED_ASSETS_END ---

const ROOT_FRONTEND_FILES = new Set([
  '/index.html',
  '/styles.css',
  '/app.js',
  '/manifest.webmanifest',
  '/icon.svg',
]);

function findFrontendFile(safePath) {
  const rel = safePath.slice(1); // e.g. 'index.html'
  const candidates = [
    path.join(PUBLIC_DIR, rel),
    path.join(__dirname, 'Public', rel),
    path.join(__dirname, rel),
  ];
  // Also check 1-level subdirectories (e.g. if user uploaded a folder into GitHub)
  try {
    for (const entry of fs.readdirSync(__dirname, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== 'data' && entry.name !== 'node_modules' && !entry.name.startsWith('.')) {
        candidates.push(path.join(__dirname, entry.name, 'public', rel));
        candidates.push(path.join(__dirname, entry.name, rel));
      }
    }
  } catch {}
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function serveStatic(req, res, pathname) {
  const safePath = pathname === '/' ? '/index.html' : pathname;
  const resolved = path.normalize(path.join(PUBLIC_DIR, safePath));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  const sendFile = (filePath) => {
    fs.readFile(filePath, (err, content) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      res.end(content);
    });
  };

  if (fs.existsSync(resolved)) {
    return sendFile(resolved);
  }
  if (ROOT_FRONTEND_FILES.has(safePath)) {
    const found = findFrontendFile(safePath);
    if (found) return sendFile(found);
    if (EMBEDDED_ASSETS[safePath]) {
      const ext = path.extname(safePath).toLowerCase();
      const buf = Buffer.from(EMBEDDED_ASSETS[safePath], 'utf8');
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': buf.length,
      });
      return res.end(buf);
    }
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  return res.end('Not found');
}

async function handleApi(req, res, urlObj) {
  const { pathname, searchParams } = urlObj;
  const method = req.method;

  if (method === 'GET' && pathname === '/api/me') {
    const user = getSessionUser(req);
    return sendJson(res, 200, {
      user: user ? { id: user.id, email: user.email, name: user.name, role: user.role } : null,
    });
  }

  if (method === 'POST' && pathname === '/api/auth/login') {
    const body = await readJsonBody(req);
    const mode = body.mode === 'owner' ? 'owner' : 'editor';
    const rawEmail = String(body.email || '').trim().toLowerCase();

    if (mode === 'owner') {
      const ownerEmail = rawEmail || 'owner@studio.local';
      if (!isValidEmail(ownerEmail)) {
        return sendJson(res, 400, { error: 'Please enter a valid email address.' });
      }
      let user = db.prepare('SELECT * FROM users WHERE email = ?').get(ownerEmail);
      if (user && user.role !== 'owner') {
        return sendJson(res, 403, { error: 'That email belongs to an editor account.' });
      }
      if (!user) {
        // Allow owner login with default or custom owner email if they are the studio owner
        const existingOwner = db.prepare("SELECT * FROM users WHERE role = 'owner' LIMIT 1").get();
        if (existingOwner && !rawEmail) {
          user = existingOwner;
        } else {
          const displayName = String(body.name || '').trim() || 'Studio Owner';
          const info = db
            .prepare('INSERT INTO users (email, name, role, created_at) VALUES (?, ?, ?, ?)')
            .run(ownerEmail, displayName, 'owner', new Date().toISOString());
          user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
        }
      }
      const token = crypto.randomBytes(24).toString('hex');
      const now = new Date();
      const expires = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
      db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
        token,
        user.id,
        now.toISOString(),
        expires.toISOString()
      );
      return sendJson(
        res,
        200,
        { user: { id: user.id, email: user.email, name: user.name, role: user.role } },
        { 'Set-Cookie': `sid=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` }
      );
    }

    // Editor login by email ID
    if (!isValidEmail(rawEmail)) {
      return sendJson(res, 400, { error: 'Please enter a valid editor email address.' });
    }
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(rawEmail);
    if (user && user.role === 'owner') {
      return sendJson(res, 403, { error: 'This email is registered as Owner. Switch to the Owner tab to sign in.' });
    }
    if (!user) {
      const displayName = String(body.name || '').trim() || nameFromEmail(rawEmail);
      const info = db
        .prepare('INSERT INTO users (email, name, role, created_at) VALUES (?, ?, ?, ?)')
        .run(rawEmail, displayName, 'editor', new Date().toISOString());
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
    } else if (body.name && String(body.name).trim()) {
      const nextName = String(body.name).trim();
      db.prepare('UPDATE users SET name = ? WHERE id = ?').run(nextName, user.id);
      user.name = nextName;
    }

    const token = crypto.randomBytes(24).toString('hex');
    const now = new Date();
    const expires = new Date(now.getTime() + 30 * 24 * 3600 * 1000);
    db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      token,
      user.id,
      now.toISOString(),
      expires.toISOString()
    );

    return sendJson(
      res,
      200,
      { user: { id: user.id, email: user.email, name: user.name, role: user.role } },
      { 'Set-Cookie': `sid=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` }
    );
  }

  if (method === 'POST' && pathname === '/api/auth/logout') {
    const user = getSessionUser(req);
    if (user) {
      db.prepare('DELETE FROM sessions WHERE token = ?').run(user.token);
    }
    return sendJson(
      res,
      200,
      { ok: true },
      { 'Set-Cookie': 'sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' }
    );
  }

  // Protected routes below
  const user = getSessionUser(req);
  if (!user) {
    return sendJson(res, 401, { error: 'Authentication required' });
  }

  if (method === 'GET' && pathname === '/api/editors') {
    if (user.role !== 'owner') {
      return sendJson(res, 403, { error: 'Owner access required' });
    }
    const editors = db
      .prepare(`
        SELECT
          u.id,
          u.email,
          u.name,
          COUNT(v.id) AS total_videos,
          COALESCE(SUM(CASE WHEN v.is_reviewed = 0 THEN 1 ELSE 0 END), 0) AS unreviewed_videos,
          COALESCE(SUM(CASE WHEN v.is_paid = 0 THEN 1 ELSE 0 END), 0) AS unpaid_videos,
          COALESCE(SUM(CASE WHEN v.is_paid = 0 AND v.amount IS NOT NULL THEN v.amount ELSE 0 END), 0) AS unpaid_amount
        FROM users u
        LEFT JOIN videos v ON v.editor_id = u.id
        WHERE u.role = 'editor'
        GROUP BY u.id
        ORDER BY u.name ASC
      `)
      .all();
    return sendJson(res, 200, { editors });
  }

  if (method === 'GET' && pathname === '/api/videos') {
    const where = [];
    const params = [];

    if (user.role === 'editor') {
      where.push('v.editor_id = ?');
      params.push(user.id);
    } else {
      const editorId = searchParams.get('editorId');
      if (editorId && editorId !== 'all') {
        where.push('v.editor_id = ?');
        params.push(Number(editorId));
      }
    }

    const filter = searchParams.get('filter') || 'all';
    if (filter === 'unreviewed') where.push('v.is_reviewed = 0');
    else if (filter === 'reviewed') where.push('v.is_reviewed = 1');
    else if (filter === 'unpaid') where.push('v.is_paid = 0');
    else if (filter === 'paid') where.push('v.is_paid = 1');
    else if (filter === 'reviewed_unpaid') where.push('v.is_reviewed = 1 AND v.is_paid = 0');

    const q = (searchParams.get('q') || '').trim().toLowerCase();
    if (q) {
      where.push('(LOWER(v.title) LIKE ? OR LOWER(v.notes) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(u.name) LIKE ?)');
      const like = `%${q}%`;
      params.push(like, like, like, like);
    }

    const sort = searchParams.get('sort') || 'newest';
    let orderBy = 'v.created_at DESC, v.id DESC';
    if (sort === 'oldest') orderBy = 'v.created_at ASC, v.id ASC';
    else if (sort === 'unreviewed_first') orderBy = 'v.is_reviewed ASC, v.created_at DESC';
    else if (sort === 'unpaid_first') orderBy = 'v.is_paid ASC, v.created_at DESC';
    else if (sort === 'editor') orderBy = 'u.name ASC, v.created_at DESC';

    const whereClause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const rows = db
      .prepare(`
        SELECT
          v.*,
          u.email AS editor_email,
          u.name AS editor_name,
          (SELECT COUNT(*) FROM comments c WHERE c.video_id = v.id) AS comment_count,
          (SELECT c.body FROM comments c WHERE c.video_id = v.id ORDER BY c.created_at DESC, c.id DESC LIMIT 1) AS latest_comment
        FROM videos v
        JOIN users u ON u.id = v.editor_id
        ${whereClause}
        ORDER BY ${orderBy}
      `)
      .all(...params);

    const statsWhere = user.role === 'editor' ? 'WHERE editor_id = ?' : '';
    const statsParams = user.role === 'editor' ? [user.id] : [];
    const stats = db
      .prepare(`
        SELECT
          COUNT(*) AS total,
          COALESCE(SUM(CASE WHEN is_reviewed = 1 THEN 1 ELSE 0 END), 0) AS reviewed,
          COALESCE(SUM(CASE WHEN is_reviewed = 0 THEN 1 ELSE 0 END), 0) AS unreviewed,
          COALESCE(SUM(CASE WHEN is_paid = 1 THEN 1 ELSE 0 END), 0) AS paid,
          COALESCE(SUM(CASE WHEN is_paid = 0 THEN 1 ELSE 0 END), 0) AS unpaid,
          COALESCE(SUM(CASE WHEN is_paid = 0 AND amount IS NOT NULL THEN amount ELSE 0 END), 0) AS unpaid_amount,
          COALESCE(SUM(CASE WHEN is_paid = 1 AND amount IS NOT NULL THEN amount ELSE 0 END), 0) AS paid_amount
        FROM videos
        ${statsWhere}
      `)
      .get(...statsParams);

    const videos = rows.map((r) => ({
      ...r,
      is_reviewed: Boolean(r.is_reviewed),
      is_paid: Boolean(r.is_paid),
    }));

    return sendJson(res, 200, { videos, stats });
  }

  if (method === 'POST' && pathname === '/api/videos') {
    const body = await readJsonBody(req);
    const title = String(body.title || '').trim();
    const driveUrl = String(body.drive_url || '').trim();
    const notes = String(body.notes || '').trim();
    const amountRaw = body.amount;
    const amount =
      amountRaw === '' || amountRaw === null || amountRaw === undefined
        ? null
        : Number(amountRaw);

    if (!title) {
      return sendJson(res, 400, { error: 'Video title is required.' });
    }
    if (!isValidHttpUrl(driveUrl)) {
      return sendJson(res, 400, { error: 'Please provide a valid Google Drive or video URL (starting with http:// or https://).' });
    }
    if (amount !== null && (!Number.isFinite(amount) || amount < 0)) {
      return sendJson(res, 400, { error: 'Amount must be a positive number.' });
    }

    const versionRaw = Number(body.version);
    const version = Number.isInteger(versionRaw) && versionRaw > 0 ? versionRaw : 1;

    const now = new Date().toISOString();
    const info = db
      .prepare(`
        INSERT INTO videos (title, drive_url, notes, amount, verdict, version, editor_id, is_reviewed, reviewed_at, is_paid, paid_at, created_at)
        VALUES (?, ?, ?, ?, 'pending', ?, ?, 0, NULL, 0, NULL, ?)
      `)
      .run(title, driveUrl, notes, amount, version, user.id, now);

    const created = getVideoWithComments(Number(info.lastInsertRowid));
    return sendJson(res, 201, { video: created });
  }

  if (method === 'POST' && pathname === '/api/videos/bulk-pay') {
    if (user.role !== 'owner') {
      return sendJson(res, 403, { error: 'Owner access required' });
    }
    const body = await readJsonBody(req);
    const now = new Date().toISOString();
    let result;
    if (body.editorId) {
      result = db
        .prepare('UPDATE videos SET is_paid = 1, paid_at = ? WHERE editor_id = ? AND is_paid = 0')
        .run(now, Number(body.editorId));
    } else if (body.allReviewedUnpaid) {
      result = db
        .prepare('UPDATE videos SET is_paid = 1, paid_at = ? WHERE is_reviewed = 1 AND is_paid = 0')
        .run(now);
    } else {
      return sendJson(res, 400, { error: 'Specify editorId or allReviewedUnpaid.' });
    }
    return sendJson(res, 200, { updated: Number(result.changes || 0) });
  }

  if (method === 'GET' && pathname === '/api/videos/export.csv') {
    if (user.role !== 'owner') {
      return sendJson(res, 403, { error: 'Owner access required' });
    }
    const rows = db
      .prepare(`
        SELECT v.id, v.title, v.version, u.name AS editor_name, u.email AS editor_email,
               v.is_reviewed, v.verdict, v.is_paid, v.amount, v.drive_url, v.created_at, v.reviewed_at, v.paid_at
        FROM videos v
        JOIN users u ON u.id = v.editor_id
        ORDER BY v.created_at DESC, v.id DESC
      `)
      .all();

    const csvCell = (val) => `"${String(val ?? '').replace(/"/g, '""')}"`;
    const header = ['ID', 'Title', 'Version', 'Editor', 'Email', 'Reviewed', 'Verdict', 'Paid', 'Amount', 'Drive URL', 'Submitted At', 'Reviewed At', 'Paid At'];
    const lines = [header.join(',')];
    for (const r of rows) {
      lines.push(
        [
          r.id,
          r.title,
          `v${r.version || 1}`,
          r.editor_name,
          r.editor_email,
          r.is_reviewed ? 'Yes' : 'No',
          r.verdict || 'pending',
          r.is_paid ? 'Yes' : 'No',
          r.amount ?? '',
          r.drive_url,
          r.created_at,
          r.reviewed_at ?? '',
          r.paid_at ?? '',
        ]
          .map(csvCell)
          .join(',')
      );
    }
    const csv = lines.join('\r\n');
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="cutcheck-videos-ledger.csv"',
      'Content-Length': Buffer.byteLength(csv),
    });
    return res.end(csv);
  }

  const videoMatch = pathname.match(/^\/api\/videos\/(\d+)$/);
  if (videoMatch) {
    const videoId = Number(videoMatch[1]);
    const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
    if (!existing) {
      return sendJson(res, 404, { error: 'Video not found' });
    }
    if (user.role === 'editor' && existing.editor_id !== user.id) {
      return sendJson(res, 403, { error: 'Access denied' });
    }

    if (method === 'GET') {
      return sendJson(res, 200, { video: getVideoWithComments(videoId) });
    }

    if (method === 'PATCH') {
      const body = await readJsonBody(req);
      const updates = [];
      const params = [];

      if (user.role === 'owner') {
        if (typeof body.is_reviewed === 'boolean') {
          updates.push('is_reviewed = ?', 'reviewed_at = ?');
          params.push(body.is_reviewed ? 1 : 0, body.is_reviewed ? existing.reviewed_at || new Date().toISOString() : null);
        }
        if (typeof body.is_paid === 'boolean') {
          updates.push('is_paid = ?', 'paid_at = ?');
          params.push(body.is_paid ? 1 : 0, body.is_paid ? existing.paid_at || new Date().toISOString() : null);
        }
        if (body.amount !== undefined) {
          const amt = body.amount === '' || body.amount === null ? null : Number(body.amount);
          if (amt !== null && (!Number.isFinite(amt) || amt < 0)) {
            return sendJson(res, 400, { error: 'Amount must be a positive number.' });
          }
          updates.push('amount = ?');
          params.push(amt);
        }
        if (typeof body.verdict === 'string' && ['pending', 'approved', 'revision'].includes(body.verdict)) {
          updates.push('verdict = ?');
          params.push(body.verdict);
          if (body.verdict !== 'pending' && !existing.is_reviewed) {
            updates.push('is_reviewed = 1', 'reviewed_at = ?');
            params.push(new Date().toISOString());
          }
        }
      }

      if (body.version !== undefined) {
        const ver = Number(body.version);
        if (Number.isInteger(ver) && ver > 0) {
          updates.push('version = ?');
          params.push(ver);
        }
      }

      if (typeof body.title === 'string' && body.title.trim()) {
        updates.push('title = ?');
        params.push(body.title.trim());
      }
      if (typeof body.drive_url === 'string' && body.drive_url.trim()) {
        if (!isValidHttpUrl(body.drive_url.trim())) {
          return sendJson(res, 400, { error: 'Invalid Drive URL.' });
        }
        updates.push('drive_url = ?');
        params.push(body.drive_url.trim());
      }
      if (typeof body.notes === 'string') {
        updates.push('notes = ?');
        params.push(body.notes.trim());
      }

      if (updates.length === 0) {
        return sendJson(res, 400, { error: 'No valid fields to update.' });
      }

      params.push(videoId);
      db.prepare(`UPDATE videos SET ${updates.join(', ')} WHERE id = ?`).run(...params);
      return sendJson(res, 200, { video: getVideoWithComments(videoId) });
    }

    if (method === 'DELETE') {
      if (user.role === 'editor' && existing.is_paid) {
        return sendJson(res, 403, { error: 'Paid videos cannot be deleted by the editor.' });
      }
      db.prepare('DELETE FROM videos WHERE id = ?').run(videoId);
      return sendJson(res, 200, { ok: true });
    }
  }

  const openMatch = pathname.match(/^\/api\/videos\/(\d+)\/open$/);
  if (method === 'POST' && openMatch) {
    const videoId = Number(openMatch[1]);
    const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
    if (!existing) {
      return sendJson(res, 404, { error: 'Video not found' });
    }
    if (user.role === 'editor' && existing.editor_id !== user.id) {
      return sendJson(res, 403, { error: 'Access denied' });
    }

    let autoMarked = false;
    if (user.role === 'owner' && !existing.is_reviewed) {
      db.prepare('UPDATE videos SET is_reviewed = 1, reviewed_at = ? WHERE id = ?').run(
        new Date().toISOString(),
        videoId
      );
      autoMarked = true;
    }

    return sendJson(res, 200, {
      video: getVideoWithComments(videoId),
      auto_marked_reviewed: autoMarked,
    });
  }

  const commentsMatch = pathname.match(/^\/api\/videos\/(\d+)\/comments$/);
  if (method === 'POST' && commentsMatch) {
    const videoId = Number(commentsMatch[1]);
    const existing = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId);
    if (!existing) {
      return sendJson(res, 404, { error: 'Video not found' });
    }
    if (user.role === 'editor' && existing.editor_id !== user.id) {
      return sendJson(res, 403, { error: 'Access denied' });
    }

    const body = await readJsonBody(req);
    const text = String(body.body || '').trim();
    if (!text) {
      return sendJson(res, 400, { error: 'Comment cannot be empty.' });
    }

    const now = new Date().toISOString();
    const info = db
      .prepare('INSERT INTO comments (video_id, author_id, body, created_at) VALUES (?, ?, ?, ?)')
      .run(videoId, user.id, text, now);

    // If owner comments on an unreviewed video, also mark it reviewed
    if (user.role === 'owner' && !existing.is_reviewed) {
      db.prepare('UPDATE videos SET is_reviewed = 1, reviewed_at = ? WHERE id = ?').run(now, videoId);
    }

    const comment = db
      .prepare(`
        SELECT
          c.id,
          c.video_id,
          c.body,
          c.created_at,
          u.id AS author_id,
          u.name AS author_name,
          u.email AS author_email,
          u.role AS author_role
        FROM comments c
        JOIN users u ON u.id = c.author_id
        WHERE c.id = ?
      `)
      .get(Number(info.lastInsertRowid));

    return sendJson(res, 201, { comment, video: getVideoWithComments(videoId) });
  }

  // Real-time Chat Endpoints (SSE + REST)
  if (method === 'GET' && pathname === '/api/chat/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ userId: user.id })}\n\n`);

    if (!chatClients.has(user.id)) {
      chatClients.set(user.id, new Set());
    }
    const set = chatClients.get(user.id);
    set.add(res);

    const heartbeat = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(heartbeat);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      set.delete(res);
      if (set.size === 0) chatClients.delete(user.id);
    });
    return;
  }

  if (method === 'GET' && pathname === '/api/chat/threads') {
    const targetRole = user.role === 'owner' ? 'editor' : 'owner';
    const peers = db
      .prepare(`
        SELECT DISTINCT u.id, u.email, u.name, u.role
        FROM users u
        WHERE u.id != ? AND (
          u.role = ?
          OR EXISTS (
            SELECT 1 FROM messages m
            WHERE (m.sender_id = ? AND m.recipient_id = u.id)
               OR (m.sender_id = u.id AND m.recipient_id = ?)
          )
        )
        ORDER BY u.name ASC
      `)
      .all(user.id, targetRole, user.id, user.id);

    const threads = peers.map((p) => {
      const unreadRow = db
        .prepare('SELECT COUNT(*) AS count FROM messages WHERE sender_id = ? AND recipient_id = ? AND is_read = 0')
        .get(p.id, user.id);
      const lastMsg = db
        .prepare(`
          SELECT body, created_at, sender_id
          FROM messages
          WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?)
          ORDER BY created_at DESC, id DESC
          LIMIT 1
        `)
        .get(user.id, p.id, p.id, user.id);

      return {
        ...p,
        unread_count: unreadRow ? unreadRow.count : 0,
        last_message: lastMsg ? lastMsg.body : '',
        last_message_at: lastMsg ? lastMsg.created_at : null,
      };
    });

    const totalUnread = threads.reduce((sum, t) => sum + t.unread_count, 0);
    return sendJson(res, 200, { threads, total_unread: totalUnread });
  }

  if (method === 'POST' && pathname === '/api/chat/start') {
    const body = await readJsonBody(req);
    const email = String(body.email || '').trim().toLowerCase();
    if (!isValidEmail(email)) {
      return sendJson(res, 400, { error: 'Please enter a valid email ID.' });
    }
    if (email === user.email.toLowerCase()) {
      return sendJson(res, 400, { error: 'You cannot start a chat with yourself.' });
    }
    let peer = db.prepare('SELECT id, email, name, role FROM users WHERE email = ?').get(email);
    if (!peer) {
      const displayName = String(body.name || '').trim() || nameFromEmail(email);
      const info = db
        .prepare('INSERT INTO users (email, name, role, created_at) VALUES (?, ?, ?, ?)')
        .run(email, displayName, 'editor', new Date().toISOString());
      peer = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
    }
    return sendJson(res, 200, { peer });
  }

  if (method === 'GET' && pathname === '/api/chat/messages') {
    const peerId = Number(searchParams.get('peerId'));
    if (!Number.isFinite(peerId) || peerId <= 0) {
      return sendJson(res, 400, { error: 'Valid peerId is required.' });
    }
    const peer = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?').get(peerId);
    if (!peer) {
      return sendJson(res, 404, { error: 'User not found.' });
    }

    db.prepare('UPDATE messages SET is_read = 1 WHERE sender_id = ? AND recipient_id = ? AND is_read = 0').run(
      peerId,
      user.id
    );

    const messages = db
      .prepare(`
        SELECT m.*, u.name AS sender_name, u.role AS sender_role, v.title AS video_title
        FROM messages m
        JOIN users u ON u.id = m.sender_id
        LEFT JOIN videos v ON v.id = m.video_id
        WHERE (m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?)
        ORDER BY m.created_at ASC, m.id ASC
      `)
      .all(user.id, peerId, peerId, user.id);

    return sendJson(res, 200, { peer, messages });
  }

  if (method === 'POST' && pathname === '/api/chat/messages') {
    const body = await readJsonBody(req);
    const recipientId = Number(body.recipientId);
    const text = String(body.body || '').trim();
    const videoId = body.videoId ? Number(body.videoId) : null;
    if (!Number.isFinite(recipientId) || recipientId <= 0) {
      return sendJson(res, 400, { error: 'Valid recipientId is required.' });
    }
    if (!text) {
      return sendJson(res, 400, { error: 'Message cannot be empty.' });
    }
    const recipient = db.prepare('SELECT id, email, name, role FROM users WHERE id = ?').get(recipientId);
    if (!recipient) {
      return sendJson(res, 404, { error: 'Recipient not found.' });
    }

    let validVideoId = null;
    if (videoId && Number.isFinite(videoId)) {
      const vid = db.prepare('SELECT id FROM videos WHERE id = ?').get(videoId);
      if (vid) validVideoId = vid.id;
    }

    const now = new Date().toISOString();
    const info = db
      .prepare('INSERT INTO messages (sender_id, recipient_id, video_id, body, is_read, created_at) VALUES (?, ?, ?, ?, 0, ?)')
      .run(user.id, recipientId, validVideoId, text, now);

    const message = db
      .prepare(`
        SELECT m.*, u.name AS sender_name, u.role AS sender_role, v.title AS video_title
        FROM messages m
        JOIN users u ON u.id = m.sender_id
        LEFT JOIN videos v ON v.id = m.video_id
        WHERE m.id = ?
      `)
      .get(Number(info.lastInsertRowid));

    pushChatEvent(recipientId, 'chat_message', { message });
    pushChatEvent(user.id, 'chat_message', { message });

    return sendJson(res, 201, { message });
  }

  return sendJson(res, 404, { error: 'API route not found' });
}

const server = http.createServer(async (req, res) => {
  try {
    const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (urlObj.pathname.startsWith('/api/')) {
      return await handleApi(req, res, urlObj);
    }
    return serveStatic(req, res, urlObj.pathname);
  } catch (err) {
    console.error('Server error:', err);
    return sendJson(res, 500, { error: err.message || 'Internal server error' });
  }
});

const HOST = process.env.HOST || '0.0.0.0';
server.listen(PORT, HOST, () => {
  console.log(`CutCheck Video Tracker running at http://127.0.0.1:${PORT} (listening on ${HOST})`);
});
