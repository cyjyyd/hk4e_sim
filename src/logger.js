'use strict';

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
let currentLevel = LEVELS[String(process.env.SDK_LOG_LEVEL || 'info').toLowerCase()];
if (currentLevel === undefined) currentLevel = LEVELS.info;

function setLevel(name) {
  const next = LEVELS[String(name || '').toLowerCase()];
  if (next !== undefined) currentLevel = next;
}

function emit(method, level, args) {
  if (LEVELS[level] <= currentLevel) console[method](...args);
}

const logger = {
  error: (...args) => emit('error', 'error', args),
  warn: (...args) => emit('warn', 'warn', args),
  info: (...args) => emit('log', 'info', args),
  debug: (...args) => emit('log', 'debug', args),
};

module.exports = { logger, setLevel };
