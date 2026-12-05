// Run from any directory. Missing local SDKs are informational; invalid app assets fail.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
const isMac = process.platform === 'darwin';

function checkPng(src, sizes) {
  if (!/^\/[\w-]+\.png$/.test(src)) throw new Error('public의 앱 아이콘 PNG 경로를 확인하세요.');
  const file = join(publicDir, src);
  if (!existsSync(file)) throw new Error(`아이콘 누락 · ${src}`);
  const png = readFileSync(file);
  if (png.length < 45 || png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
      png.readUInt32BE(8) !== 13 || png.toString('ascii', 12, 16) !== 'IHDR' ||
      png.toString('hex', png.length - 12) !== '0000000049454e44ae426082') {
    throw new Error(`PNG 형식 오류 · ${src}`);
  }
  const actual = `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
  if (sizes !== actual) throw new Error(`${src} · 선언 ${sizes}, 실제 ${actual}`);
  console.log(`  ${src} · ${actual}`);
}

function checkAssets() {
  const manifest = JSON.parse(readFileSync(join(publicDir, 'manifest.json'), 'utf8'));
  if (!manifest.name?.trim() || !manifest.short_name?.trim()) throw new Error('앱 이름을 확인하세요.');
  if (manifest.start_url !== '/') throw new Error('QT 월드의 시작 경로(/)를 확인하세요.');
  console.log(`${manifest.name} · 홈 화면 이름 ${manifest.short_name} · 시작 경로 ${manifest.start_url}`);
  const icons = manifest.icons.filter(icon => icon.type === 'image/png');
  for (const icon of icons) checkPng(icon.src, icon.sizes);
  for (const [sizes, purpose] of [['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]) {
    if (!icons.some(icon => icon.sizes === sizes && (icon.purpose ?? 'any').split(/\s+/).includes(purpose))) {
      throw new Error(`설치 아이콘 누락 · ${sizes} ${purpose}`);
    }
  }
  checkPng('/apple-touch-icon.png', '180x180');
}

function output(command, args) {
  const run = spawnSync(command, args, { encoding: 'utf8', timeout: 15000 });
  return run.status === 0 ? run.stdout.trim() || run.stderr.trim() : '';
}

function checkApple() {
  if (!isMac) return console.log('iOS · Mac에서 Xcode와 시뮬레이터 런타임을 확인하세요.');
  const selected = process.env.DEVELOPER_DIR || output('xcode-select', ['-p']);
  const version = selected && !selected.endsWith('/CommandLineTools') &&
    output('xcodebuild', ['-version']).match(/^Xcode [\d.]+/m)?.[0];
  if (!version) return console.log('iOS · Xcode의 Settings → Locations에서 전체 Xcode를 선택하세요.');
  console.log(`iOS · ${version}`);
  const runtimes = output('xcrun', ['simctl', 'list', 'runtimes', '--json']);
  if (!runtimes) return console.log('  simctl 런타임 조회 실패 · Xcode를 열고 초기 설정을 확인하세요.');
  const versions = JSON.parse(runtimes).runtimes
    .filter(runtime => runtime.isAvailable && runtime.identifier.includes('.SimRuntime.iOS-'))
    .map(runtime => runtime.version);
  console.log(`  iOS 시뮬레이터 · ${versions.join(', ') || '사용 가능한 런타임 없음'}`);
}

function checkAndroid() {
  const sdk = [
    process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT,
    join(homedir(), isMac ? 'Library/Android/sdk' : 'Android/Sdk'),
  ].find(path => path && existsSync(path));
  const platforms = sdk && join(sdk, 'platforms');
  const installed = platforms && existsSync(platforms)
    ? readdirSync(platforms).filter(name => /^android-[\w.-]+$/.test(name) && existsSync(join(platforms, name, 'android.jar')))
    : [];
  console.log(`Android SDK 플랫폼 · ${installed.join(', ') || '설정 경로에서 찾지 못함'}`);
  const adb = (sdk && output(join(sdk, 'platform-tools/adb'), ['version'])) || output('adb', ['version']);
  console.log(`  adb · ${adb.match(/Android Debug Bridge version ([\d.]+)/)?.[1] || '실행 가능한 도구를 찾지 못함'}`);
  const javaHome = process.env.JAVA_HOME;
  const javac = (javaHome && output(join(javaHome, 'bin/javac'), ['-version'])) || output('javac', ['-version']);
  console.log(`  Java 컴파일러 · ${javac.match(/javac ([\w.+-]+)/)?.[1] || 'JAVA_HOME과 PATH에서 찾지 못함'}`);
}

try {
  checkAssets();
} catch (error) {
  console.error(`앱 자산 확인 실패 · ${error.message}`);
  process.exitCode = 1;
}
checkApple();
checkAndroid();
