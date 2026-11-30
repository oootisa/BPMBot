import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");
const cacheDir = path.join(dist, "cache");
const targets = new Set(["win", "linux-x64", "linux-arm64"]);

const help = spawnSync(process.execPath, ["--help"], { encoding: "utf8" });
const helpText = `${help.stdout ?? ""}\n${help.stderr ?? ""}`;
if (!helpText.includes("--build-sea")) {
  console.error(
    "Сборка бинарника требует Node.js 25.5 или новее (флаг --build-sea). " +
      `Сейчас ${process.version}. Запуск через node index.js требует Node.js 24.5 или новее.`
  );
  process.exit(1);
}

const target = parseTarget();
if (!targets.has(target)) {
  console.error(`Неизвестная цель «${target}». Допустимо: ${[...targets].join(", ")}.`);
  process.exit(1);
}

if (target === "win" && process.platform !== "win32") {
  console.error("Windows-бинарник собирается на Windows.");
  process.exit(1);
}

mkdirSync(dist, { recursive: true });

await esbuild.build({
  absWorkingDir: root,
  entryPoints: ["index.js"],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  outfile: "dist/bpmbot.cjs",
  legalComments: "none",
  logLevel: "info",
});

const native = isNativeTarget(target);
const outputName = target === "win" ? "BPMBot.exe" : `BPMBot-${target}`;
const executable = native ? undefined : await linuxNodeBinary(target);

const seaConfig = {
  main: "dist/bpmbot.cjs",
  mainFormat: "commonjs",
  output: `dist/${outputName}`,
  disableExperimentalSEAWarning: true,
  useCodeCache: native,
};
if (executable) {
  seaConfig.executable = executable.split(path.sep).join("/");
}

const seaConfigPath = path.join(dist, "sea-config.json");
writeFileSync(seaConfigPath, `${JSON.stringify(seaConfig, null, 2)}\n`);

const build = spawnSync(process.execPath, ["--build-sea", seaConfigPath], {
  cwd: root,
  stdio: "inherit",
});

if (build.status !== 0) {
  process.exit(build.status ?? 1);
}

const outputPath = path.join(dist, outputName);
console.log(`Готово: ${outputPath}`);
if (target.startsWith("linux")) {
  console.log("На сервере: chmod +x, положите .env в ту же папку и запустите файл.");
} else {
  console.log("Положите .env в ту же папку, что и BPMBot.exe, и запустите файл.");
}

function parseTarget() {
  const flag = process.argv.indexOf("--target");
  if (flag !== -1 && process.argv[flag + 1]) {
    return process.argv[flag + 1];
  }
  const inline = process.argv.find((arg) => arg.startsWith("--target="));
  if (inline) {
    return inline.slice("--target=".length);
  }
  if (process.platform === "win32") {
    return "win";
  }
  if (process.platform === "linux") {
    return `linux-${process.arch}`;
  }
  console.error(`Платформа ${process.platform} не поддерживается. Укажите --target linux-x64 или linux-arm64.`);
  process.exit(1);
}

function isNativeTarget(name) {
  if (name === "win") {
    return process.platform === "win32";
  }
  return process.platform === "linux" && name === `linux-${process.arch}`;
}

async function linuxNodeBinary(name) {
  const folder = `node-${process.version}-${name}`;
  const archiveName = `${folder}.tar.xz`;
  const archivePath = path.join(cacheDir, archiveName);
  const binaryPath = path.join(cacheDir, folder, "bin", "node");

  mkdirSync(cacheDir, { recursive: true });
  const expected = await linuxNodeChecksum(archiveName);
  if (!fileSha256(archivePath, expected)) {
    const url = `https://nodejs.org/dist/${process.version}/${archiveName}`;
    console.log(`Скачиваю ${url}`);
    await download(url, archivePath);
    if (!fileSha256(archivePath, expected)) {
      rmSync(archivePath, { force: true });
      throw new Error(`Контрольная сумма ${archiveName} не совпала с SHASUMS256.txt`);
    }
  }

  rmSync(path.join(cacheDir, folder), { recursive: true, force: true });
  // Только bin/node: на Windows полный tar падает на симлинках npm/npx.
  const member = `${folder}/bin/node`;
  const extracted = spawnSync("tar", ["-xJf", archivePath, "-C", cacheDir, member], {
    stdio: "inherit",
  });
  if (extracted.status !== 0) {
    throw new Error("Не удалось распаковать архив Node.js. Нужен tar с поддержкой xz.");
  }
  return path.relative(root, binaryPath);
}

async function linuxNodeChecksum(archiveName) {
  const url = `https://nodejs.org/dist/${process.version}/SHASUMS256.txt`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Не удалось скачать ${url}: ${response.status}`);
  }
  const text = await response.text();
  const line = text.split("\n").find((row) => row.endsWith(`  ${archiveName}`));
  if (!line) {
    throw new Error(`В SHASUMS256.txt нет ${archiveName}`);
  }
  return line.slice(0, 64);
}

function fileSha256(file, expected) {
  try {
    const hash = createHash("sha256");
    hash.update(readFileSync(file));
    return hash.digest("hex") === expected;
  } catch {
    return false;
  }
}

async function download(url, dest) {
  const response = await fetch(url);
  if (!response.ok || !response.body) {
    throw new Error(`Не удалось скачать ${url}: ${response.status}`);
  }
  await pipeline(Readable.fromWeb(response.body), createWriteStream(dest));
}
