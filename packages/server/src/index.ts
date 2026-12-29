#!/usr/bin/env -S node --disable-warning=ExperimentalWarning
// devnotes-dashboard: the dashboard's API and web app on http://127.0.0.1:<port> (local only).
import { fileURLToPath } from 'node:url';
import { startDashboard } from './dashboard.js';

const dash = await startDashboard({ webRoot: fileURLToPath(new URL('../../web/dist', import.meta.url)) });
console.log(`Devnotes dashboard: ${dash.url}  (notes in ${dash.root})`);

const shutdown = () => dash.close().finally(() => process.exit(0));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
