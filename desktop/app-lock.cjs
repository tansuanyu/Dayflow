/* eslint-disable @typescript-eslint/no-require-imports -- Electron app lock is shared by CommonJS tests and runtime. */
const { randomBytes, scryptSync, timingSafeEqual } = require("node:crypto");
const { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require("node:fs");
const path = require("node:path");

const PASSWORD_MIN_LENGTH = 4;
const PASSWORD_MAX_LENGTH = 128;
const KEY_LENGTH = 32;

function appLockError(message, code = "VALIDATION") {
  const error = new Error(message);
  error.code = code;
  return error;
}

function validatePassword(password) {
  if (typeof password !== "string") throw appLockError("密码格式无效");
  if (password.length < PASSWORD_MIN_LENGTH) throw appLockError(`密码至少需要 ${PASSWORD_MIN_LENGTH} 个字符`);
  if (password.length > PASSWORD_MAX_LENGTH) throw appLockError(`密码最多允许 ${PASSWORD_MAX_LENGTH} 个字符`);
  return password;
}

function readCredential(filename) {
  if (!existsSync(filename)) return null;
  try {
    const value = JSON.parse(readFileSync(filename, "utf8"));
    if (value?.version !== 1 || value?.algorithm !== "scrypt" || typeof value.salt !== "string" || typeof value.hash !== "string") return null;
    const salt = Buffer.from(value.salt, "base64");
    const hash = Buffer.from(value.hash, "base64");
    if (salt.length !== 16 || hash.length !== KEY_LENGTH) return null;
    return { salt, hash };
  } catch {
    return null;
  }
}

function hasPassword(filename) {
  return readCredential(filename) !== null;
}

function verifyPassword(filename, password) {
  if (typeof password !== "string" || password.length > PASSWORD_MAX_LENGTH) return false;
  const credential = readCredential(filename);
  if (!credential) return false;
  const candidate = scryptSync(password, credential.salt, KEY_LENGTH, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(candidate, credential.hash);
}

function setPassword(filename, password) {
  validatePassword(password);
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, KEY_LENGTH, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  const value = {
    version: 1,
    algorithm: "scrypt",
    salt: salt.toString("base64"),
    hash: hash.toString("base64"),
  };
  mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}-${Date.now()}.tmp`;
  const previous = `${filename}.${process.pid}-${Date.now()}.previous`;
  try {
    writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
    if (existsSync(filename)) renameSync(filename, previous);
    renameSync(temporary, filename);
    try { rmSync(previous, { force: true }); } catch { /* The active credential has already been replaced safely. */ }
  } catch (error) {
    rmSync(temporary, { force: true });
    if (!existsSync(filename) && existsSync(previous)) renameSync(previous, filename);
    throw error;
  }
  return true;
}

function removePassword(filename) {
  rmSync(filename, { force: true });
  return true;
}

module.exports = {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  hasPassword,
  readCredential,
  removePassword,
  setPassword,
  validatePassword,
  verifyPassword,
};
