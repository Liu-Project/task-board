import fs from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';

const root = path.resolve(process.argv[2] ?? 'web/dist');
const exts = new Set(['.js', '.css', '.svg', '.json', '.map']);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

if (!fs.existsSync(root)) {
  console.error(`[precompress] 目录不存在：${root}`);
  process.exit(1);
}

let files = 0;
let savedBr = 0;
let savedGz = 0;
for (const file of walk(root)) {
  if (!exts.has(path.extname(file))) continue;
  const stat = fs.statSync(file);
  const brFile = `${file}.br`;
  const gzFile = `${file}.gz`;
  const fresh = (target) => {
    try {
      return fs.statSync(target).mtimeMs >= stat.mtimeMs;
    } catch {
      return false;
    }
  };
  const raw = fs.readFileSync(file);
  if (!fresh(brFile)) {
    const br = brotliCompressSync(raw, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 11 }
    });
    fs.writeFileSync(brFile, br);
  }
  if (!fresh(gzFile)) {
    fs.writeFileSync(gzFile, gzipSync(raw, { level: 9 }));
  }
  files += 1;
  savedBr += stat.size - fs.statSync(brFile).size;
  savedGz += stat.size - fs.statSync(gzFile).size;
}

console.log(
  `[precompress] ${files} 个文件，brotli 节省 ${(savedBr / 1024).toFixed(1)} KB，gzip 节省 ${(savedGz / 1024).toFixed(1)} KB`
);
